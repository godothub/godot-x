/**************************************************************************/
/*  library_godot_audio.js                                                */
/**************************************************************************/
/*                         This file is part of:                          */
/*                             GODOT ENGINE                               */
/*                        https://godotengine.org                         */
/**************************************************************************/
/* Copyright (c) 2014-present Godot Engine contributors (see AUTHORS.md). */
/* Copyright (c) 2007-2014 Juan Linietsky, Ariel Manzur.                  */
/*                                                                        */
/* Permission is hereby granted, free of charge, to any person obtaining  */
/* a copy of this software and associated documentation files (the        */
/* "Software"), to deal in the Software without restriction, including    */
/* without limitation the rights to use, copy, modify, merge, publish,    */
/* distribute, sublicense, and/or sell copies of the Software, and to     */
/* permit persons to whom the Software is furnished to do so, subject to  */
/* the following conditions:                                              */
/*                                                                        */
/* The above copyright notice and this permission notice shall be         */
/* included in all copies or substantial portions of the Software.        */
/*                                                                        */
/* THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,        */
/* EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF     */
/* MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. */
/* IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY   */
/* CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT,   */
/* TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE      */
/* SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.                 */
/**************************************************************************/

// Keep the upstream Web Audio mixer for short samples. Only native streams
// bypass its playback graph, sharing its IDs, buses and completion callback.
const wxAudio = LibraryManager.library.$GodotAudio;
wxAudio.WX = {
	DEBUG: false,
	MAX_POOL_SIZE: 16,
	DEFAULT_CACHE_LIMIT_BYTES: 8 * 1024 * 1024,
	DEFAULT_NATIVE_MIN_DURATION_SECONDS: 3,
	nativeStreams: null,
	activePlaybacks: null,
	contextPool: null,
	busVolumes: null,
	busMutes: null,
	subpackageLoads: null,
	manifest: null,
	fs: null,
	cacheDir: "",
	cacheIndexPath: "",
	cacheRecords: null,
	cacheRefs: null,
	cacheLocks: null,
	invalidCacheHashes: null,
	cacheHashStreams: null,
	cacheBytes: 0,
	cacheLimitBytes: 0,
	tempCounter: 0,

	getRoot: function () {
		if (typeof GameGlobal !== "undefined") {
			return GameGlobal;
		}
		if (typeof globalThis !== "undefined") {
			return globalThis;
		}
		return {};
	},

	init: function () {
		if (typeof wx === "undefined") {
			return;
		}

		const configuredLimit = Number(
			GodotAudio.WX.getRoot().__godotMinigameNativeAudioCacheLimitBytes
		);
		GodotAudio.WX.cacheLimitBytes =
			Number.isFinite(configuredLimit) && configuredLimit > 0
				? Math.floor(configuredLimit)
				: GodotAudio.WX.DEFAULT_CACHE_LIMIT_BYTES;
		GodotAudio.WX.nativeStreams = new Map();
		GodotAudio.WX.activePlaybacks = new Map();
		GodotAudio.WX.contextPool = [];
		GodotAudio.WX.busVolumes = new Map();
		GodotAudio.WX.busMutes = new Map();
		GodotAudio.WX.subpackageLoads = new Map();
		GodotAudio.WX.cacheRecords = new Map();
		GodotAudio.WX.cacheRefs = new Map();
		GodotAudio.WX.cacheLocks = new Set();
		GodotAudio.WX.invalidCacheHashes = new Set();
		GodotAudio.WX.cacheHashStreams = new Map();
		GodotAudio.WX.cacheBytes = 0;
		GodotAudio.WX.tempCounter = 0;
		GodotAudio.WX.fs = wx.getFileSystemManager();
		GodotAudio.WX.cacheDir = `${wx.env.USER_DATA_PATH}/godot_native_audio`;
		GodotAudio.WX.cacheIndexPath = `${GodotAudio.WX.cacheDir}/index.json`;
		GodotAudio.WX.manifest =
			GodotAudio.WX.getRoot().__godotMinigameNativeAudioManifest || {};

		GodotAudio.WX.initializeCache();
		GodotAudio.WX.getRoot().GodotAudioDebug = {
			setDebug: (enabled) => {
				GodotAudio.WX.DEBUG = Boolean(enabled);
			},
			getStats: () => ({
				streams: GodotAudio.WX.nativeStreams.size,
				activePlaybacks: GodotAudio.WX.activePlaybacks.size,
				pooledContexts: GodotAudio.WX.contextPool.length,
				cacheBytes: GodotAudio.WX.cacheBytes,
				cacheLimitBytes: GodotAudio.WX.cacheLimitBytes,
				cacheEntries: GodotAudio.WX.cacheRecords.size,
			}),
			listStreams: () => Array.from(GodotAudio.WX.nativeStreams.entries()),
			listCache: () => Array.from(GodotAudio.WX.cacheRecords.values()),
		};
	},

	log: function (message) {
		if (GodotAudio.WX.DEBUG) {
			console.log(`[GodotAudioWX] ${message}`);
		}
	},

	error: function (message, error) {
		console.error(`[GodotAudioWX] ${message}`, error || "");
	},

	getNativeMinDuration: function () {
		const configured = Number(
			GodotAudio.WX.getRoot().__godotMinigameNativeAudioMinDurationSeconds
		);
		return Number.isFinite(configured) && configured >= 0
			? configured
			: GodotAudio.WX.DEFAULT_NATIVE_MIN_DURATION_SECONDS;
	},

	fileExists: function (path) {
		try {
			GodotAudio.WX.fs.statSync(path);
			return true;
		} catch (e) {
			return false;
		}
	},

	directoryExists: function (path) {
		try {
			const stat = GodotAudio.WX.fs.statSync(path);
			return typeof stat.isDirectory !== "function" || stat.isDirectory();
		} catch (e) {
			return false;
		}
	},

	safeUnlink: function (path) {
		try {
			if (GodotAudio.WX.fileExists(path)) {
				GodotAudio.WX.fs.unlinkSync(path);
			}
		} catch (e) {
			GodotAudio.WX.error(`Failed to remove ${path}`, e);
		}
	},

	initializeCache: function () {
		if (!GodotAudio.WX.directoryExists(GodotAudio.WX.cacheDir)) {
			try {
				GodotAudio.WX.fs.mkdirSync(GodotAudio.WX.cacheDir, true);
			} catch (e) {
				if (!GodotAudio.WX.directoryExists(GodotAudio.WX.cacheDir)) {
					GodotAudio.WX.error("Failed to create native audio cache", e);
					return;
				}
			}
		}

		const backupPath = `${GodotAudio.WX.cacheIndexPath}.bak`;
		if (
			!GodotAudio.WX.fileExists(GodotAudio.WX.cacheIndexPath) &&
			GodotAudio.WX.fileExists(backupPath)
		) {
			try {
				GodotAudio.WX.fs.renameSync(backupPath, GodotAudio.WX.cacheIndexPath);
			} catch (e) {
				GodotAudio.WX.error("Failed to restore audio cache index", e);
			}
		}

		let indexedEntries = {};
		try {
			if (GodotAudio.WX.fileExists(GodotAudio.WX.cacheIndexPath)) {
				const parsed = JSON.parse(
					GodotAudio.WX.fs.readFileSync(GodotAudio.WX.cacheIndexPath, "utf8")
				);
				indexedEntries =
					parsed && parsed.entries && typeof parsed.entries === "object"
						? parsed.entries
						: {};
			}
		} catch (e) {
			GodotAudio.WX.error("Audio cache index is invalid; rebuilding it", e);
		}

		let files = [];
		try {
			files = GodotAudio.WX.fs.readdirSync(GodotAudio.WX.cacheDir);
		} catch (e) {
			GodotAudio.WX.error("Failed to list native audio cache", e);
		}
		const liveFiles = new Set();
		files.forEach((file) => {
			if (file.endsWith(".tmp") || file === "index.json.bak") {
				GodotAudio.WX.safeUnlink(`${GodotAudio.WX.cacheDir}/${file}`);
			} else if (file !== "index.json") {
				liveFiles.add(file);
			}
		});

		Object.keys(indexedEntries).forEach((hash) => {
			const entry = indexedEntries[hash];
			if (!/^[0-9a-f]{64}$/.test(hash) || !entry || typeof entry.file !== "string") {
				return;
			}
			const path = `${GodotAudio.WX.cacheDir}/${entry.file}`;
			if (!liveFiles.has(entry.file)) {
				return;
			}
			try {
				const stat = GodotAudio.WX.fs.statSync(path);
				if (Number(entry.size) !== Number(stat.size)) {
					GodotAudio.WX.safeUnlink(path);
					liveFiles.delete(entry.file);
					return;
				}
				const codec = entry.file.includes(".") ? entry.file.split(".").pop() : "bin";
				GodotAudio.WX.cacheRecords.set(hash, {
					hash,
					file: entry.file,
					path,
					size: Number(stat.size),
					lastAccess: Number(entry.lastAccess) || 0,
					codec: String(entry.codec || codec),
				});
				GodotAudio.WX.cacheBytes += Number(stat.size);
				liveFiles.delete(entry.file);
			} catch (e) {
				GodotAudio.WX.safeUnlink(path);
			}
		});

		liveFiles.forEach((file) => {
			const match = /^([0-9a-f]{64})\.([a-z0-9]+)$/.exec(file);
			const path = `${GodotAudio.WX.cacheDir}/${file}`;
			if (!match) {
				GodotAudio.WX.safeUnlink(path);
				return;
			}
			try {
				const stat = GodotAudio.WX.fs.statSync(path);
				GodotAudio.WX.cacheRecords.set(match[1], {
					hash: match[1],
					file,
					path,
					size: Number(stat.size),
					lastAccess: 0,
					codec: match[2],
				});
				GodotAudio.WX.cacheBytes += Number(stat.size);
			} catch (e) {
				GodotAudio.WX.safeUnlink(path);
			}
		});

		GodotAudio.WX.evictFor(0, "");
		GodotAudio.WX.persistCacheIndex();
	},

	persistCacheIndex: function () {
		const entries = {};
		GodotAudio.WX.cacheRecords.forEach((entry, hash) => {
			entries[hash] = {
				file: entry.file,
				size: entry.size,
				lastAccess: entry.lastAccess,
				codec: entry.codec,
			};
		});
		const tempPath = `${GodotAudio.WX.cacheIndexPath}.${Date.now()}.${GodotAudio.WX.tempCounter++}.tmp`;
		const backupPath = `${GodotAudio.WX.cacheIndexPath}.bak`;
		try {
			GodotAudio.WX.fs.writeFileSync(
				tempPath,
				JSON.stringify({ version: 1, entries }),
				"utf8"
			);
			GodotAudio.WX.safeUnlink(backupPath);
			if (GodotAudio.WX.fileExists(GodotAudio.WX.cacheIndexPath)) {
				GodotAudio.WX.fs.renameSync(GodotAudio.WX.cacheIndexPath, backupPath);
			}
			GodotAudio.WX.fs.renameSync(tempPath, GodotAudio.WX.cacheIndexPath);
			GodotAudio.WX.safeUnlink(backupPath);
		} catch (e) {
			GodotAudio.WX.safeUnlink(tempPath);
			if (
				!GodotAudio.WX.fileExists(GodotAudio.WX.cacheIndexPath) &&
				GodotAudio.WX.fileExists(backupPath)
			) {
				try {
					GodotAudio.WX.fs.renameSync(backupPath, GodotAudio.WX.cacheIndexPath);
				} catch (restoreError) {
					GodotAudio.WX.error("Failed to restore audio cache index", restoreError);
				}
			}
			GodotAudio.WX.error("Failed to persist audio cache index", e);
		}
	},

	removeCacheRecord: function (hash) {
		const entry = GodotAudio.WX.cacheRecords.get(hash);
		if (!entry) {
			GodotAudio.WX.invalidCacheHashes.delete(hash);
			return;
		}
		GodotAudio.WX.safeUnlink(entry.path);
		GodotAudio.WX.cacheRecords.delete(hash);
		GodotAudio.WX.invalidCacheHashes.delete(hash);
		GodotAudio.WX.cacheBytes = Math.max(0, GodotAudio.WX.cacheBytes - entry.size);
		const streamIds = GodotAudio.WX.cacheHashStreams.get(hash);
		if (streamIds) {
			streamIds.forEach((streamId) => GodotAudio.WX.nativeStreams.delete(streamId));
			GodotAudio.WX.cacheHashStreams.delete(hash);
		}
	},

	invalidateCacheRecord: function (hash) {
		if (!GodotAudio.WX.cacheRecords.has(hash)) {
			GodotAudio.WX.invalidCacheHashes.delete(hash);
			return;
		}
		if ((GodotAudio.WX.cacheRefs.get(hash) || 0) > 0) {
			GodotAudio.WX.invalidCacheHashes.add(hash);
			return;
		}
		GodotAudio.WX.removeCacheRecord(hash);
		GodotAudio.WX.persistCacheIndex();
	},

	evictFor: function (incomingSize, protectedHash) {
		if (incomingSize > GodotAudio.WX.cacheLimitBytes) {
			return false;
		}
		const candidates = Array.from(GodotAudio.WX.cacheRecords.values())
			.filter(
				(entry) =>
					entry.hash !== protectedHash &&
					(GodotAudio.WX.cacheRefs.get(entry.hash) || 0) === 0 &&
					!GodotAudio.WX.cacheLocks.has(entry.hash)
			)
			.sort((a, b) => a.lastAccess - b.lastAccess);

		for (const entry of candidates) {
			if (GodotAudio.WX.cacheBytes + incomingSize <= GodotAudio.WX.cacheLimitBytes) {
				break;
			}
			GodotAudio.WX.removeCacheRecord(entry.hash);
		}
		return GodotAudio.WX.cacheBytes + incomingSize <= GodotAudio.WX.cacheLimitBytes;
	},

	materializeCacheFile: function (hash, codec, data) {
		const existing = GodotAudio.WX.cacheRecords.get(hash);
		if (
			existing &&
			!GodotAudio.WX.invalidCacheHashes.has(hash) &&
			GodotAudio.WX.fileExists(existing.path)
		) {
			existing.lastAccess = Date.now();
			GodotAudio.WX.persistCacheIndex();
			return existing.path;
		}
		if (existing) {
			GodotAudio.WX.invalidateCacheRecord(hash);
			if (GodotAudio.WX.cacheRecords.has(hash)) {
				return "";
			}
		}

		const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
		if (!GodotAudio.WX.evictFor(bytes.byteLength, hash)) {
			GodotAudio.WX.error(
				`Native audio needs ${bytes.byteLength} bytes, exceeding the ${GodotAudio.WX.cacheLimitBytes}-byte cache limit. Increase it explicitly or export this file into a package.`
			);
			return "";
		}

		const safeCodec = String(codec || "bin")
			.toLowerCase()
			.replace(/[^a-z0-9]/g, "");
		const file = `${hash}.${safeCodec}`;
		const targetPath = `${GodotAudio.WX.cacheDir}/${file}`;
		const tempPath = `${GodotAudio.WX.cacheDir}/.${hash}.${Date.now()}.${GodotAudio.WX.tempCounter++}.tmp`;
		GodotAudio.WX.cacheLocks.add(hash);
		try {
			const buffer = bytes.buffer.slice(
				bytes.byteOffset,
				bytes.byteOffset + bytes.byteLength
			);
			GodotAudio.WX.fs.writeFileSync(tempPath, buffer, "binary");
			const stat = GodotAudio.WX.fs.statSync(tempPath);
			if (Number(stat.size) !== bytes.byteLength) {
				throw new Error(`short write: expected ${bytes.byteLength}, got ${stat.size}`);
			}
			if (GodotAudio.WX.fileExists(targetPath)) {
				GodotAudio.WX.safeUnlink(tempPath);
			} else {
				GodotAudio.WX.fs.renameSync(tempPath, targetPath);
			}
			const targetStat = GodotAudio.WX.fs.statSync(targetPath);
			const entry = {
				hash,
				file,
				path: targetPath,
				size: Number(targetStat.size),
				lastAccess: Date.now(),
				codec: safeCodec,
			};
			GodotAudio.WX.cacheRecords.set(hash, entry);
			GodotAudio.WX.cacheBytes += entry.size;
			GodotAudio.WX.persistCacheIndex();
			return targetPath;
		} catch (e) {
			GodotAudio.WX.safeUnlink(tempPath);
			GodotAudio.WX.error(`Failed to cache native audio ${hash}`, e);
			return "";
		} finally {
			GodotAudio.WX.cacheLocks.delete(hash);
		}
	},

	trackCacheStream: function (hash, streamObjectId) {
		let streamIds = GodotAudio.WX.cacheHashStreams.get(hash);
		if (!streamIds) {
			streamIds = new Set();
			GodotAudio.WX.cacheHashStreams.set(hash, streamIds);
		}
		streamIds.add(streamObjectId);
	},

	acquireCache: function (hash) {
		const entry = GodotAudio.WX.cacheRecords.get(hash);
		if (!entry || !GodotAudio.WX.fileExists(entry.path)) {
			GodotAudio.WX.removeCacheRecord(hash);
			GodotAudio.WX.persistCacheIndex();
			return false;
		}
		if (GodotAudio.WX.invalidCacheHashes.has(hash)) {
			GodotAudio.WX.invalidateCacheRecord(hash);
			return false;
		}
		GodotAudio.WX.cacheRefs.set(hash, (GodotAudio.WX.cacheRefs.get(hash) || 0) + 1);
		entry.lastAccess = Date.now();
		GodotAudio.WX.persistCacheIndex();
		return true;
	},

	releaseCache: function (hash) {
		const refs = GodotAudio.WX.cacheRefs.get(hash) || 0;
		if (refs <= 1) {
			GodotAudio.WX.cacheRefs.delete(hash);
			if (GodotAudio.WX.invalidCacheHashes.has(hash)) {
				GodotAudio.WX.removeCacheRecord(hash);
				GodotAudio.WX.persistCacheIndex();
			}
		} else {
			GodotAudio.WX.cacheRefs.set(hash, refs - 1);
		}
	},

	resolveManifestAsset: function (sourcePath, sourceUid, contentHash) {
		const manifest = GodotAudio.WX.manifest || {};
		const aliases =
			manifest.aliases && typeof manifest.aliases === "object" ? manifest.aliases : {};
		const assets =
			manifest.assets && typeof manifest.assets === "object" ? manifest.assets : {};
		const candidates = [contentHash, aliases[sourceUid], aliases[sourcePath]].filter(Boolean);
		for (const hash of candidates) {
			const asset = assets[hash];
			if (asset && typeof asset.src === "string" && asset.src.length > 0) {
				return {
					kind: "package",
					hash,
					path: asset.src,
					subpackage: String(asset.subpackage || ""),
					codec: String(asset.codec || ""),
				};
			}
		}
		return null;
	},

	encodeWAV: function (leftChannel, rightChannel, sampleRate) {
		const length = leftChannel.length + rightChannel.length;
		const buffer = new ArrayBuffer(44 + length * 2);
		const view = new DataView(buffer);
		const writeString = (offset, value) => {
			for (let i = 0; i < value.length; i++) {
				view.setUint8(offset + i, value.charCodeAt(i));
			}
		};
		writeString(0, "RIFF");
		view.setUint32(4, 36 + length * 2, true);
		writeString(8, "WAVE");
		writeString(12, "fmt ");
		view.setUint32(16, 16, true);
		view.setUint16(20, 1, true);
		view.setUint16(22, 2, true);
		view.setUint32(24, sampleRate, true);
		view.setUint32(28, sampleRate * 4, true);
		view.setUint16(32, 4, true);
		view.setUint16(34, 16, true);
		writeString(36, "data");
		view.setUint32(40, length * 2, true);
		let offset = 44;
		for (let i = 0; i < leftChannel.length; i++) {
			view.setInt16(offset, Math.max(-1, Math.min(1, leftChannel[i])) * 0x7fff, true);
			offset += 2;
			view.setInt16(offset, Math.max(-1, Math.min(1, rightChannel[i])) * 0x7fff, true);
			offset += 2;
		}
		return buffer;
	},

	registerNativeStream: function (
		streamObjectId,
		sourcePath,
		sourceUid,
		contentHash,
		dataPtr,
		dataSize,
		codec,
		loopMode,
		framesTotal,
		sampleRate
	) {
		if (GodotAudio.WX.nativeStreams.has(streamObjectId)) {
			return;
		}

		const packaged = GodotAudio.WX.resolveManifestAsset(
			sourcePath,
			sourceUid,
			contentHash
		);
		if (packaged) {
			packaged.loopMode = loopMode;
			GodotAudio.WX.nativeStreams.set(streamObjectId, packaged);
			return;
		}

		if (!dataPtr || dataSize <= 0 || !/^[0-9a-f]{64}$/.test(contentHash)) {
			GodotAudio.WX.error(
				`No packaged source or valid cache content for ${sourceUid || sourcePath || streamObjectId}`
			);
			return;
		}

		let audioBytes;
		let outputCodec = String(codec || "").toLowerCase();
		if (outputCodec === "pcm_f32_planar") {
			const expectedWavSize = 44 + framesTotal * 4;
			if (expectedWavSize > GodotAudio.WX.cacheLimitBytes) {
				GodotAudio.WX.error(
					`Decoded WAV fallback needs ${expectedWavSize} bytes, exceeding the ${GodotAudio.WX.cacheLimitBytes}-byte native audio cache limit. Export this audio into a package or increase the limit explicitly.`
				);
				return;
			}
			const left = new Float32Array(
				GodotRuntime.heapSub(HEAPF32, dataPtr, framesTotal)
			);
			const right = new Float32Array(
				GodotRuntime.heapSub(HEAPF32, dataPtr + framesTotal * 4, framesTotal)
			);
			audioBytes = new Uint8Array(
				GodotAudio.WX.encodeWAV(left, right, sampleRate)
			);
			outputCodec = "wav";
		} else {
			audioBytes = new Uint8Array(
				GodotRuntime.heapSlice(HEAPU8, dataPtr, dataSize)
			);
		}

		const path = GodotAudio.WX.materializeCacheFile(
			contentHash,
			outputCodec,
			audioBytes
		);
		if (!path) {
			return;
		}
		GodotAudio.WX.nativeStreams.set(streamObjectId, {
			kind: "cache",
			hash: contentHash,
			path,
			codec: outputCodec,
			loopMode,
		});
		GodotAudio.WX.trackCacheStream(contentHash, streamObjectId);
	},

	isStreamRegistered: function (streamObjectId) {
		const streamInfo =
			GodotAudio.WX.nativeStreams && GodotAudio.WX.nativeStreams.get(streamObjectId);
		if (!streamInfo) {
			return false;
		}
		if (streamInfo.kind === "cache" && !GodotAudio.WX.fileExists(streamInfo.path)) {
			GodotAudio.WX.nativeStreams.delete(streamObjectId);
			return false;
		}
		return true;
	},

	unregisterStream: function (streamObjectId) {
		const streamInfo =
			GodotAudio.WX.nativeStreams && GodotAudio.WX.nativeStreams.get(streamObjectId);
		if (!streamInfo) {
			return false;
		}
		GodotAudio.WX.nativeStreams.delete(streamObjectId);
		if (streamInfo.kind === "cache") {
			const streamIds = GodotAudio.WX.cacheHashStreams.get(streamInfo.hash);
			if (streamIds) {
				streamIds.delete(streamObjectId);
				if (streamIds.size === 0) {
					GodotAudio.WX.cacheHashStreams.delete(streamInfo.hash);
				}
			}
		}
		return true;
	},

	ensureSubpackage: function (name) {
		if (!name) {
			return Promise.resolve();
		}
		const existing = GodotAudio.WX.subpackageLoads.get(name);
		if (existing) {
			return existing;
		}
		const loading = new Promise((resolve, reject) => {
			if (typeof wx.loadSubpackage !== "function") {
				reject(new Error("wx.loadSubpackage is unavailable"));
				return;
			}
			wx.loadSubpackage({ name, success: resolve, fail: reject });
		});
		GodotAudio.WX.subpackageLoads.set(name, loading);
		loading.catch(() => GodotAudio.WX.subpackageLoads.delete(name));
		return loading;
	},

	dbToLinear: function (db) {
		return Math.exp(db * 0.11512925464970228);
	},

	calculateFinalVolume: function (baseVolume, busIndex) {
		if (GodotAudio.WX.busMutes.get(busIndex) || false) {
			return 0;
		}
		const busVolumeDb = GodotAudio.WX.busVolumes.get(busIndex) || 0;
		return Math.max(
			0,
			Math.min(1, baseVolume * GodotAudio.WX.dbToLinear(busVolumeDb))
		);
	},

	getContext: function (desiredSrc) {
		if (desiredSrc) {
			const matchingIndex = GodotAudio.WX.contextPool.findIndex(
				(ctx) => ctx.src === desiredSrc
			);
			if (matchingIndex !== -1) {
				const ctx = GodotAudio.WX.contextPool[matchingIndex];
				GodotAudio.WX.contextPool.splice(matchingIndex, 1);
				return ctx;
			}
		}
		return wx.createInnerAudioContext();
	},

	resetContext: function (ctx) {
		ctx.offCanplay();
		ctx.offPlay();
		ctx.offPause();
		ctx.offStop();
		ctx.offEnded();
		ctx.offTimeUpdate();
		ctx.offError();
		ctx.offWaiting();
		ctx.offSeeking();
		ctx.offSeeked();
		ctx.autoplay = false;
		ctx.loop = false;
		ctx.volume = 1;
		ctx.playbackRate = 1;
		ctx.startTime = 0;
	},

	destroyContext: function (ctx) {
		if (!ctx) {
			return;
		}
		try {
			GodotAudio.WX.resetContext(ctx);
			ctx.stop();
		} catch (e) {
			// Ignore teardown errors from already released contexts.
		}
		if (typeof ctx.destroy === "function") {
			ctx.destroy();
		}
	},

	releaseContext: function (ctx) {
		if (!ctx) {
			return;
		}
		GodotAudio.WX.resetContext(ctx);
		if (GodotAudio.WX.contextPool.length >= GodotAudio.WX.MAX_POOL_SIZE) {
			GodotAudio.WX.destroyContext(ctx);
			return;
		}
		GodotAudio.WX.contextPool.push(ctx);
	},

	notifyFinished: function (playbackObjectId) {
		if (GodotAudio.WX.playbacks) {
			GodotAudio.WX.playbacks.delete(playbackObjectId);
		}
		if (!GodotAudio.sampleFinishedCallback) {
			return;
		}
		const playbackIdPtr = GodotRuntime.allocString(playbackObjectId);
		GodotAudio.sampleFinishedCallback(playbackIdPtr);
		GodotRuntime.free(playbackIdPtr);
	},

	cleanupPlayback: function (playbackObjectId, ctx, destroy) {
		const playback = GodotAudio.WX.activePlaybacks.get(playbackObjectId);
		if (!playback || (ctx && playback.ctx !== ctx)) {
			return false;
		}
		GodotAudio.WX.activePlaybacks.delete(playbackObjectId);
		playback.cancelled = true;
		if (playback.hashRef) {
			GodotAudio.WX.releaseCache(playback.streamInfo.hash);
			playback.hashRef = false;
		}
		if (playback.ctx) {
			if (destroy) {
				GodotAudio.WX.destroyContext(playback.ctx);
			} else {
				GodotAudio.WX.releaseContext(playback.ctx);
			}
		}
		return true;
	},

	startSample: function (
		playbackObjectId,
		streamObjectId,
		busIndex,
		offset,
		pitchScale,
		volumePtr
	) {
		const streamInfo = GodotAudio.WX.nativeStreams.get(streamObjectId);
		if (!streamInfo) {
			GodotAudio.WX.error(`Native stream ${streamObjectId} is not registered`);
			return;
		}
		GodotAudio.WX.stopSample(playbackObjectId);
		const volume = typeof volumePtr === "number" ? GodotRuntime.heapSub(HEAPF32, volumePtr, 8) : volumePtr;
		const playback = {
			ctx: null,
			streamInfo,
			busIndex,
			baseVolume: Math.max(volume[0], volume[1]),
			cancelled: false,
			paused: false,
			pitchScale,
			hashRef: false,
		};
		if (streamInfo.kind === "cache") {
			if (!GodotAudio.WX.acquireCache(streamInfo.hash)) {
				GodotAudio.WX.notifyFinished(playbackObjectId);
				return;
			}
			playback.hashRef = true;
		}
		GodotAudio.WX.activePlaybacks.set(playbackObjectId, playback);

		const beginPlayback = () => {
			if (
				playback.cancelled ||
				GodotAudio.WX.activePlaybacks.get(playbackObjectId) !== playback
			) {
				return;
			}
			const ctx = GodotAudio.WX.getContext(streamInfo.path);
			playback.ctx = ctx;
			GodotAudio.WX.resetContext(ctx);
			if (ctx.src !== streamInfo.path) {
				ctx.src = streamInfo.path;
			}
			ctx.volume = GodotAudio.WX.calculateFinalVolume(
				playback.baseVolume,
				playback.busIndex
			);
			ctx.playbackRate = Math.max(0.5, Math.min(2, playback.pitchScale));
			ctx.loop = streamInfo.loopMode === "forward";
			ctx.startTime = offset > 0 ? offset : 0;
			ctx.onEnded(() => {
				if (GodotAudio.WX.cleanupPlayback(playbackObjectId, ctx, false)) {
					GodotAudio.WX.notifyFinished(playbackObjectId);
				}
			});
			ctx.onStop(() => {
				if (GodotAudio.WX.cleanupPlayback(playbackObjectId, ctx, false)) {
					GodotAudio.WX.notifyFinished(playbackObjectId);
				}
			});
			ctx.onError((error) => {
				GodotAudio.WX.error(`Playback error for ${playbackObjectId}`, error);
				const cleaned = GodotAudio.WX.cleanupPlayback(playbackObjectId, ctx, true);
				if (cleaned && streamInfo.kind === "cache") {
					GodotAudio.WX.invalidateCacheRecord(streamInfo.hash);
				}
				if (cleaned) {
					GodotAudio.WX.notifyFinished(playbackObjectId);
				}
			});
			try {
				if (!playback.paused) {
					ctx.play();
				}
			} catch (error) {
				GodotAudio.WX.error(`Playback start failed for ${playbackObjectId}`, error);
				const cleaned = GodotAudio.WX.cleanupPlayback(playbackObjectId, ctx, true);
				if (cleaned && streamInfo.kind === "cache") {
					GodotAudio.WX.invalidateCacheRecord(streamInfo.hash);
				}
				if (cleaned) {
					GodotAudio.WX.notifyFinished(playbackObjectId);
				}
			}
		};

		GodotAudio.WX.ensureSubpackage(streamInfo.subpackage)
			.then(beginPlayback)
			.catch((error) => {
				GodotAudio.WX.error(
					`Failed to load audio subpackage ${streamInfo.subpackage}`,
					error
				);
				if (GodotAudio.WX.cleanupPlayback(playbackObjectId, null, false)) {
					GodotAudio.WX.notifyFinished(playbackObjectId);
				}
			});
	},

	stopSample: function (playbackObjectId) {
		const playback = GodotAudio.WX.activePlaybacks.get(playbackObjectId);
		if (!playback) {
			return false;
		}
		GodotAudio.WX.activePlaybacks.delete(playbackObjectId);
		playback.cancelled = true;
		if (playback.hashRef) {
			GodotAudio.WX.releaseCache(playback.streamInfo.hash);
			playback.hashRef = false;
		}
		if (playback.ctx) {
			// WeChat may deliver onStop asynchronously. A context with a pending
			// stop event must never be reused for a different playback.
			GodotAudio.WX.destroyContext(playback.ctx);
		}
		return true;
	},

	setPause: function (playbackObjectId, paused) {
		const playback = GodotAudio.WX.activePlaybacks.get(playbackObjectId);
		if (!playback) {
			return false;
		}
		playback.paused = paused;
		if (playback.ctx) {
			if (paused) {
				playback.ctx.pause();
			} else {
				playback.ctx.play();
			}
		}
		return true;
	},

	isActive: function (playbackObjectId) {
		return GodotAudio.WX.activePlaybacks.has(playbackObjectId);
	},

	getPosition: function (playbackObjectId) {
		const playback = GodotAudio.WX.activePlaybacks.get(playbackObjectId);
		return playback && playback.ctx ? playback.ctx.currentTime : 0;
	},

	updatePitchScale: function (playbackObjectId, pitchScale) {
		const playback = GodotAudio.WX.activePlaybacks.get(playbackObjectId);
		if (!playback) {
			return false;
		}
		playback.pitchScale = pitchScale;
		if (playback.ctx) {
			playback.ctx.playbackRate = Math.max(0.5, Math.min(2, playback.pitchScale));
		}
		return true;
	},

	updateVolume: function (playbackObjectId, volumePtr) {
		const playback = GodotAudio.WX.activePlaybacks.get(playbackObjectId);
		if (!playback) {
			return false;
		}
		const volume = typeof volumePtr === "number" ? GodotRuntime.heapSub(HEAPF32, volumePtr, 8) : volumePtr;
		playback.baseVolume = Math.max(volume[0], volume[1]);
		if (playback.ctx) {
			playback.ctx.volume = GodotAudio.WX.calculateFinalVolume(
				playback.baseVolume,
				playback.busIndex
			);
		}
		return true;
	},

	setBusVolume: function (busIndex, volumeDb) {
		GodotAudio.WX.busVolumes.set(busIndex, volumeDb);
		GodotAudio.WX.activePlaybacks.forEach((playback) => {
			if (playback.busIndex === busIndex && playback.ctx) {
				playback.ctx.volume = GodotAudio.WX.calculateFinalVolume(
					playback.baseVolume,
					busIndex
				);
			}
		});
	},

	setBusMute: function (busIndex, enabled) {
		GodotAudio.WX.busMutes.set(busIndex, enabled);
		GodotAudio.WX.activePlaybacks.forEach((playback) => {
			if (playback.busIndex === busIndex && playback.ctx) {
				playback.ctx.volume = GodotAudio.WX.calculateFinalVolume(
					playback.baseVolume,
					busIndex
				);
			}
		});
	},
};

// Emscripten serializes JS library functions individually. Keep the original
// factory as a property so the wrapper does not depend on build-time closures.
wxAudio.webSampleDriver = wxAudio.GodotSampleDriver;
wxAudio.GodotSampleDriver = function (ctx, path) {
	const driver = GodotAudio.webSampleDriver(ctx, path);
	const native = GodotAudio.WX;
	native.init();
	native.playbacks = new Map();
	// The Web mixer splices at toIndex - 1. AudioServer passes a pre-removal
	// index and uses -1 for append. Preserve the master bus at index zero.
	let count = 0;
	function moveBus(from, to) {
		if (to !== from) {
			driver.moveBus(from, to < 0 ? count : to < from ? to + 1 : to);
		}
	}
	return {
		...driver,
		setFinishedCallback(callback) {
			GodotAudio.sampleFinishedCallback = callback;
			driver.setFinishedCallback(callback);
		},
		getStream(id) {
			return native.isStreamRegistered(id) ? native.nativeStreams.get(id) : driver.getStream(id);
		},
		removeStream(id) {
			native.unregisterStream(id);
			driver.removeStream(id);
		},
		createPlayback(id, stream) {
			if (!native.isStreamRegistered(stream)) {
				return driver.createPlayback(id, stream);
			}
			let bus = 0;
			let pitch = 1;
			let volume = [1, 1];
			const playback = {
				setVolumes(buses, values) {
					// Use the mixer bus object as a stable key when buses move.
					bus = driver.getBus(buses[0] || 0);
					const active = native.activePlaybacks.get(id);
					if (active) {
						active.busIndex = bus;
					}
					volume = values;
					native.updateVolume(id, volume);
				},
				setPitchScale(scale) {
					pitch = scale;
					native.updatePitchScale(id, scale);
				},
				start(offset) {
					native.startSample(id, stream, bus, offset, pitch, volume);
				},
				pause(paused) {
					native.setPause(id, paused);
				},
				getPlaybackPosition() {
					return native.getPosition(id);
				},
			};
			native.playbacks.set(id, playback);
			return playback;
		},
		getPlayback(id) {
			return native.isActive(id) ? native.playbacks.get(id) : driver.getPlayback(id);
		},
		removePlayback(id) {
			native.stopSample(id);
			native.playbacks.delete(id);
			driver.removePlayback(id);
		},
		setBusCount(size) {
			driver.setBusCount(size);
			count = size;
		},
		addBusAt(index) {
			const last = count++;
			driver.addBusAt(last);
			if (index > 0 && index < last) {
				moveBus(last, index);
			}
		},
		moveBus,
		removeBus(index) {
			const bus = driver.getBus(index);
			native.busVolumes.delete(bus);
			native.busMutes.delete(bus);
			driver.removeBus(index);
			count--;
		},
		getBus(index) {
			const bus = driver.getBus(index);
			if (!bus) {
				return null;
			}
			return {
				...bus,
				setMute(muted) {
					native.setBusMute(bus, muted);
					bus.setMute(muted);
				},
				setVolumeDb(db) {
					native.setBusVolume(bus, db);
					bus.setVolumeDb(db);
				},
			};
		},
		clear() {
			native.activePlaybacks.forEach((_, id) => native.stopSample(id));
			native.contextPool.forEach((context) => native.destroyContext(context));
			native.contextPool.length = 0;
			native.playbacks.clear();
			driver.clear();
		},
	};
};

const GodotWeChatAudio = {
	$GodotWeChatAudio__deps: ['$GodotAudio'],
	$GodotWeChatAudio: {},
	godot_audio_wechat_is_available__proxy: "sync",
	godot_audio_wechat_is_available__sig: "i",
	godot_audio_wechat_is_available: function () {
		return Number(typeof wx.createInnerAudioContext === "function");
	},

	godot_audio_wechat_get_native_audio_min_duration__proxy: "sync",
	godot_audio_wechat_get_native_audio_min_duration__sig: "d",
	godot_audio_wechat_get_native_audio_min_duration: function () {
		return typeof wx !== "undefined"
			? GodotAudio.WX.getNativeMinDuration()
			: Number.POSITIVE_INFINITY;
	},

	godot_audio_wechat_can_cache_pcm__proxy: "sync",
	godot_audio_wechat_can_cache_pcm__sig: "ii",
	godot_audio_wechat_can_cache_pcm: function (framesTotal) {
		return Number(
			typeof wx !== "undefined" &&
				44 + framesTotal * 4 <= GodotAudio.WX.cacheLimitBytes
		);
	},
	godot_audio_sample_register_native_stream__proxy: "sync",
	godot_audio_sample_register_native_stream__sig: "iiiiiiiiiii",
	godot_audio_sample_register_native_stream: function (
		streamObjectIdStrPtr,
		sourcePathStrPtr,
		sourceUidStrPtr,
		contentHashStrPtr,
		dataPtr,
		dataSize,
		codecStrPtr,
		loopModeStrPtr,
		framesTotal,
		sampleRate
	) {
		const id = GodotRuntime.parseString(streamObjectIdStrPtr);
		GodotAudio.WX.registerNativeStream(
			id,
			GodotRuntime.parseString(sourcePathStrPtr),
			GodotRuntime.parseString(sourceUidStrPtr),
			GodotRuntime.parseString(contentHashStrPtr),
			dataPtr,
			dataSize,
			GodotRuntime.parseString(codecStrPtr),
			GodotRuntime.parseString(loopModeStrPtr),
			framesTotal,
			sampleRate
		);
		return Number(GodotAudio.WX.isStreamRegistered(id));
	},
};
autoAddDeps(GodotWeChatAudio, '$GodotWeChatAudio');
mergeInto(LibraryManager.library, GodotWeChatAudio);
