// WXMEMFS reuses the Emscripten MEMFS implementation for in-memory operations.
// Mirror metadata at mount, load bytes on first open and flush modified files
// on close. Keep the logical file size when evicting the backing buffer.
var WXMEMFS = {
	mountpoint: '/userfs',
	userDir: '/userfs',
	wxBasePath: '',
	packs: new Map(),

	getWxPath(path) {
		if (path.startsWith('user://')) {
			path = WXMEMFS.userDir + '/' + path.slice(7);
		}
		if (path !== WXMEMFS.mountpoint && !path.startsWith(WXMEMFS.mountpoint + '/')) {
			throw new Error('Expected a path under ' + WXMEMFS.mountpoint);
		}
		return WXMEMFS.wxBasePath + path.slice(WXMEMFS.mountpoint.length);
	},

	call(method, ...args) {
		try {
			return wx.getFileSystemManager()[method](...args);
		} catch (error) {
			console.error('WXMEMFS ' + method, args[0], error);
			throw new FS.ErrnoError(29); // WASI EIO.
		}
	},

	mount(mount) {
		WXMEMFS.mountpoint = mount.mountpoint;
		WXMEMFS.wxBasePath = wx.env.USER_DATA_PATH;
		WXMEMFS.packs.clear();
		const root = WXMEMFS.createNode(null, '/', 0o40777);
		const entries = WXMEMFS.call('statSync', WXMEMFS.wxBasePath, true);
		for (const entry of entries) {
			const parts = entry.path.split('/').filter(Boolean);
			if (parts[0] === 'godot_native_audio' || parts.includes('..')) {
				continue;
			}
			let node = root;
			for (let i = 0; i < parts.length; i++) {
				const name = parts[i];
				const dir = i + 1 < parts.length || entry.stats.isDirectory();
				node = node.contents[name] || WXMEMFS.createNode(node, name, dir ? 0o40777 : 0o100666);
			}
			if (FS.isFile(node.mode)) {
				node.usedBytes = entry.stats.size;
				node.wxLoaded = false;
				if (entry.stats.lastModifiedTime) {
					node.mtime = entry.stats.lastModifiedTime * 1000;
				}
			}
		}
		return root;
	},

	createNode(parent, name, mode, dev) {
		const node = MEMFS.createNode(parent, name, mode, dev);
		if (FS.isDir(mode)) {
			node.contents = Object.create(null);
			node.node_ops = Object.assign({}, node.node_ops, WXMEMFS.dirOps);
		} else if (FS.isFile(mode)) {
			node.wxLoaded = true;
			node.wxOpen = 0;
			node.wxDirty = false;
			node.node_ops = Object.assign({}, node.node_ops, { setattr: WXMEMFS.setattr });
			node.stream_ops = Object.assign({}, node.stream_ops, WXMEMFS.streamOps);
		}
		return node;
	},

	load(node) {
		if (!node.wxLoaded) {
			const path = WXMEMFS.getWxPath(FS.getPath(node));
			node.contents = new Uint8Array(WXMEMFS.call('readFileSync', path));
			node.usedBytes = node.contents.length;
			node.wxLoaded = true;
		}
	},

	flush(node) {
		if (node.wxDirty && !node.wxDeleted) {
			const path = WXMEMFS.getWxPath(FS.getPath(node));
			const data = MEMFS.getFileDataAsTypedArray(node);
			const bytes = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
			WXMEMFS.call('writeFileSync', path, bytes);
			node.wxDirty = false;
		}
	},

	release(node) {
		if (!node.wxOpen && !node.wxDirty) {
			node.contents = new Uint8Array(0);
			node.wxLoaded = false;
		}
	},

	setattr(node, attr) {
		// FS.open performs O_TRUNC via setattr before calling stream_ops.open.
		if (attr.size !== undefined) {
			if (attr.size > 0) {
				WXMEMFS.load(node);
			}
			node.wxLoaded = true;
			node.wxDirty = true;
		}
		MEMFS.node_ops.setattr(node, attr);
		if (!node.wxOpen) {
			WXMEMFS.flush(node);
		}
	},

	dirOps: {
		mknod(parent, name, mode, dev) {
			const path = WXMEMFS.getWxPath(FS.getPath(parent)) + '/' + name;
			if (FS.isDir(mode)) {
				WXMEMFS.call('mkdirSync', path, true);
			} else {
				WXMEMFS.call('writeFileSync', path, new ArrayBuffer(0));
			}
			return WXMEMFS.createNode(parent, name, mode, dev);
		},

		rename(node, dir, name) {
			const from = FS.getPath(node);
			const to = FS.getPath(dir) + '/' + name;
			WXMEMFS.call('renameSync', WXMEMFS.getWxPath(from), WXMEMFS.getWxPath(to));
			if (dir.contents[name]) {
				dir.contents[name].wxDeleted = true;
			}
			WXMEMFS.packs.delete(from);
			WXMEMFS.packs.delete(to);
			MEMFS.node_ops.rename(node, dir, name);
		},

		unlink(parent, name) {
			const path = FS.getPath(parent) + '/' + name;
			WXMEMFS.call('unlinkSync', WXMEMFS.getWxPath(path));
			parent.contents[name].wxDeleted = true;
			WXMEMFS.packs.delete(path);
			MEMFS.node_ops.unlink(parent, name);
		},

		rmdir(parent, name) {
			const path = WXMEMFS.getWxPath(FS.getPath(parent)) + '/' + name;
			WXMEMFS.call('rmdirSync', path, false);
			MEMFS.node_ops.rmdir(parent, name);
		},
	},

	streamOps: {
		open(stream) {
			WXMEMFS.load(stream.node);
			stream.node.wxOpen++;
		},

		write(stream, buffer, offset, length, position, canOwn) {
			const bytes = MEMFS.stream_ops.write(stream, buffer, offset, length, position, canOwn);
			stream.node.wxDirty = true;
			return bytes;
		},

		close(stream) {
			const node = stream.node;
			node.wxOpen--;
			WXMEMFS.flush(node);
			const path = FS.getPath(node);
			if (!node.wxDeleted && path.toLowerCase().endsWith('.pck')) {
				WXMEMFS.packs.set(path, node);
			} else {
				WXMEMFS.release(node);
			}
		},
	},
};

GameGlobal.GODOTSDK.releasePck = function (path) {
	for (const [key, node] of WXMEMFS.packs) {
		if (WXMEMFS.getWxPath(key) === WXMEMFS.getWxPath(path)) {
			WXMEMFS.packs.delete(key);
			WXMEMFS.release(node);
			return true;
		}
	}
	return false;
};
GameGlobal.GODOTSDK.getWxPath = WXMEMFS.getWxPath;
GameGlobal.GODOTSDK.getGodotPath = function (path) {
	const prefix = WXMEMFS.getWxPath('user://');
	return path.startsWith(prefix) ? 'user://' + path.slice(prefix.length) : '';
};
