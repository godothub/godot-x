/**************************************************************************/
/*  wechat_audio.cpp                                                      */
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

#include "wechat_audio.h"

#include "core/crypto/crypto_core.h"

extern "C" {
extern int godot_audio_wechat_is_available();
extern double godot_audio_wechat_get_native_audio_min_duration();
extern int godot_audio_wechat_can_cache_pcm(int p_frames_total);
extern int godot_audio_sample_register_native_stream(const char *p_stream_object_id, const char *p_source_path, const char *p_source_uid, const char *p_content_hash, const void *p_data, int p_data_size, const char *p_codec, const char *p_loop_mode, int p_frames_total, int p_sample_rate);
}

namespace {

String sha256_hex(const uint8_t *p_data, size_t p_size, int p_sample_rate = 0) {
	CryptoCore::SHA256Context context;
	ERR_FAIL_COND_V(context.start() != OK, String());
	ERR_FAIL_COND_V(context.update(p_data, p_size) != OK, String());
	if (p_sample_rate > 0) {
		const uint32_t sample_rate = uint32_t(p_sample_rate);
		ERR_FAIL_COND_V(context.update(reinterpret_cast<const uint8_t *>(&sample_rate), sizeof(sample_rate)) != OK, String());
	}
	uint8_t digest[32];
	ERR_FAIL_COND_V(context.finish(digest) != OK, String());
	return String::hex_encode_buffer(digest, sizeof(digest));
}

} // namespace

namespace WeChatAudio {

Route register_stream(const Ref<AudioSample> &p_sample, const String &p_loop_mode, int p_mix_rate) {
	if (!godot_audio_wechat_is_available()) {
		return Route::WEB_AUDIO;
	}
	const Ref<AudioStream> &stream = p_sample->stream;
	const StringName key = SNAME("_godot_minigame_native_audio");
	const Variant value = stream->has_meta(key) ? stream->get_meta(key) : Variant();
	const bool packaged = value.get_type() == Variant::DICTIONARY;
	const Dictionary metadata = packaged ? Dictionary(value) : Dictionary();
	const double length = metadata.get("length", stream->get_length());
	if (!packaged && length < godot_audio_wechat_get_native_audio_min_duration()) {
		return Route::WEB_AUDIO;
	}

	const int frames = int(CLAMP(length * p_mix_rate, 0.0, double(INT32_MAX / 2)));
	String hash = metadata.get("content_hash", "");
	String codec = metadata.get("codec", "");
	PackedByteArray encoded;
	if (!packaged && stream->is_class("AudioStreamMP3")) {
		encoded = stream->call("get_data");
		codec = "mp3";
		hash = sha256_hex(encoded.ptr(), encoded.size());
	}

	if (!packaged && encoded.is_empty()) {
		// Reuse the Web driver's decoded sample for a WAV cache entry when it fits.
		return godot_audio_wechat_can_cache_pcm(frames) ? Route::CACHE_PCM : Route::WEB_AUDIO;
	}

	const String path = metadata.get("source_path", stream->get_path());
	const String uid = metadata.get("source_uid", "");
	const bool registered = godot_audio_sample_register_native_stream(
			itos(stream->get_instance_id()).utf8().get_data(),
			path.utf8().get_data(),
			uid.utf8().get_data(),
			hash.utf8().get_data(),
			encoded.is_empty() ? nullptr : encoded.ptr(),
			encoded.size(),
			codec.utf8().get_data(),
			p_loop_mode.utf8().get_data(),
			frames,
			p_mix_rate);
	return registered ? Route::NATIVE : Route::WEB_AUDIO;
}

bool register_pcm(const Ref<AudioSample> &p_sample, const String &p_loop_mode, int p_mix_rate, const PackedFloat32Array &p_data) {
	const String hash = sha256_hex(reinterpret_cast<const uint8_t *>(p_data.ptr()), p_data.size() * sizeof(float), p_mix_rate);
	return godot_audio_sample_register_native_stream(
			itos(p_sample->stream->get_instance_id()).utf8().get_data(),
			p_sample->stream->get_path().utf8().get_data(),
			"",
			hash.utf8().get_data(),
			p_data.ptr(),
			p_data.size() * sizeof(float),
			"pcm_f32_planar",
			p_loop_mode.utf8().get_data(),
			p_data.size() / 2,
			p_mix_rate);
}

} // namespace WeChatAudio
