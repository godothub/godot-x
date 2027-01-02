// Exercise the shipped Engine wrapper, including synchronous task rejection,
// read failures, retries and overlapping loads. Run from the repository root.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const calls = [];
const copies = [];
const reads = [];
const sdk = {
	audio: {},
	copy_to_fs(path, data) {
		if (path === '/full') { throw new Error('No space'); }
		copies.push([path, data]);
	},
};
const sandbox = {
	console,
	Features: {},
	GameGlobal: { GODOTSDK: sdk, WXWebAssembly: WebAssembly },
	window: {},
	wx: {
		getFileSystemManager: () => ({ readFile: (request) => reads.push(request) }),
		loadSubpackage(request) {
			calls.push(request);
			if (request.name === 'missing') {
				request.fail({ errMsg: 'Unknown package' });
				return undefined;
			}
			if (request.name === 'unavailable') { throw new Error('Unavailable'); }
			return { onProgressUpdate(callback) { request.progress = callback; } };
		},
	},
};
vm.createContext(sandbox);
for (const path of ['js/engine/preloader.js', 'wechat/template/engine/engine.js']) {
	vm.runInContext(fs.readFileSync('platform/web/' + path, 'utf8'), sandbox);
}

function begin(name, path) {
	const updates = [];
	const outcomes = [];
	sdk.load_pack(name, path, (step) => updates.push(step), (error) => outcomes.push(error));
	assert.equal(outcomes.length, 0, 'Completion must run after the GDScript caller starts awaiting');
	return { request: calls.at(-1), updates, outcomes };
}
const tick = () => new Promise((resolve) => setImmediate(resolve));

async function check() {
	for (const name of ['missing', 'unavailable']) {
		const job = begin(name, '/a.bin');
		await tick();
		assert.equal(job.outcomes.length, 1);
		assert.match(job.outcomes[0], /Unknown package|Unavailable/);
		assert.deepEqual(job.updates, []);
		assert.equal(reads.length, 0);
	}
	const missing = begin('a', '/missing.bin');
	missing.request.success();
	await tick();
	assert.equal(reads.length, 1);
	reads.shift().fail({ errMsg: 'File not found' });
	await tick();
	assert.match(missing.outcomes[0], /File not found/);
	assert.equal(missing.outcomes.length, 1);
	assert.deepEqual(missing.updates, []);
	for (const path of ['/empty', '/full']) {
		const job = begin('a', path);
		job.request.success();
		await tick();
		reads.shift().success({ data: new ArrayBuffer(path === '/empty' ? 0 : 4) });
		await tick();
		assert.match(job.outcomes[0], /Empty subpackage|No space/);
		assert.equal(job.outcomes.length, 1);
		assert.deepEqual(job.updates, []);
	}
	assert.deepEqual(copies, []);

	const a = begin('a', '/a.bin');
	const b = begin('b', '/b.bin');
	const progress = { progress: 54, totalBytesWritten: 54, totalBytesExpectedToWrite: 100 };
	a.request.progress(progress);
	a.request.success();
	b.request.success();
	b.request.fail({ errMsg: 'Unexpected late callback' });
	await tick();
	assert.deepEqual(reads.map((r) => r.filePath), ['/a.bin', '/b.bin']);
	const first = new ArrayBuffer(4);
	const second = new ArrayBuffer(8);
	reads.pop().success({ data: second });
	await tick();
	assert.deepEqual(copies, [['/b.bin', second]]);
	assert.deepEqual(a.outcomes, []);
	assert.deepEqual(b.outcomes, [undefined]);
	assert.deepEqual(b.updates, [100]);
	reads.pop().success({ data: first });
	await tick();
	assert.deepEqual(copies, [['/b.bin', second], ['/a.bin', first]]);
	assert.deepEqual(a.outcomes, [undefined]);
	assert.deepEqual(a.updates, [progress, 100]);
	console.log('WeChat subpackage error, retry and concurrent load tests passed');
}
check().catch((error) => { console.error(error); process.exitCode = 1; });
