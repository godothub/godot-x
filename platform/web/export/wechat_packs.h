/**************************************************************************/
/*  wechat_packs.h                                                        */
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

#pragma once

#include "core/io/pck_packer.h"
#include "editor/export/editor_export_platform.h"

// One export owns all writers. Route the imported data, remaps and generated
// resources using SaveFileInfo::source_path, never their hashed cache names.
class WeChatPacks {
	struct Pack {
		String name;
		PackedStringArray roots;
		PackedStringArray dependencies;
		Ref<PCKPacker> writer;
		int files = 0;
	};

	Vector<Pack> packs;
	String staging;
	bool split_audio = false;
	double min_duration = 3.0;
	Dictionary assets;
	Dictionary aliases;
	Dictionary manifest;
	Array audio_packages;
	String ffmpeg;
	Ref<EditorExportPreset> preset;
	HashSet<String> checked_audio;
	HashSet<String> protected_files;
	HashMap<String, Vector<uint8_t>> placeholders;
	void _protect(const String &p_path, const String &p_reason, const String &p_label);
	bool finished = false;

	Error _load_profile();
	Error _add_pack(const Dictionary &p_definition);
	Error _add_audio(const String &p_path, const String &p_pack);
	Error _finish_packs();

public:
	Vector<String> files;
	Error begin(const Ref<EditorExportPreset> &p_preset, const String &p_staging, double p_min_duration);
	Error route(EditorExportPlatform::SaveFileInfo &r_info, Vector<uint8_t> &r_data, bool &r_consumed);
	bool has_manifest() const { return !packs.is_empty(); }
	Vector<uint8_t> get_manifest() const;
	Error finish(const String &p_main, Dictionary &r_game, const Array &p_previous);
};
