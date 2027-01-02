/**************************************************************************/
/*  wechat_packs.cpp                                                      */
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

#include "wechat_packs.h"

#include "core/config/project_settings.h"
#include "core/io/config_file.h"
#include "core/io/dir_access.h"
#include "core/io/json.h"
#include "core/io/resource_loader.h"
#include "core/io/resource_saver.h"
#include "core/object/script_language.h"
#include "core/os/os.h"
#include "core/os/time.h"
#include "core/variant/variant_parser.h"
#include "editor/export/editor_export_preset.h"
#include "scene/resources/audio/audio_stream_wav.h"

#include "modules/modules_enabled.gen.h"
#ifdef MODULE_MP3_ENABLED
#include "modules/mp3/audio_stream_mp3.h"
#endif

namespace {

constexpr const char *PROFILE_PATH = "res://subpacks/subpack_profile.tres";
constexpr const char *MANIFEST_PATH = "res://subpacks/subpack_manifest.json";

Error put_text(const String &p_path, const String &p_text) {
	Error err;
	Ref<FileAccess> file = FileAccess::open(p_path, FileAccess::WRITE, &err);
	RETURN_IF_ERROR(err);
	return p_text.is_empty() || file->store_string(p_text) ? OK : ERR_FILE_CANT_WRITE;
}

Dictionary package_entry(const String &p_name) {
	Dictionary entry;
	entry["name"] = p_name;
	entry["root"] = "subpackages/" + p_name + "/";
	return entry;
}

Dictionary describe_pack(const String &p_name, const String &p_root, const String &p_file) {
	const bool main = p_name == "__main__";
	const String rel = (main ? "../" : "") + p_file.get_file();
	const String file = p_root.path_join(p_file);
	Dictionary entry;
	entry["name"] = p_name;
	entry["relative_pack_path"] = rel;
	entry["remote_path"] = rel;
	entry["wechat_pack_path"] = "/" + p_file;
	entry["wechat_subpackage_name"] = main ? "engine" : p_name;
	entry["size_bytes"] = FileAccess::get_size(file);
	entry["sha256"] = FileAccess::get_sha256(file);
	return entry;
}

bool matches_filter(const Vector<String> &p_patterns, const String &p_path) {
	for (const String &pattern : p_patterns) {
		if (p_path.matchn(pattern) || p_path.trim_prefix("res://").matchn(pattern)) {
			return true;
		}
	}
	return false;
}

} // namespace

Error WeChatPacks::_add_pack(const Dictionary &p_definition) {
	Pack pack;
	pack.name = String(p_definition.get("name", "")).strip_edges();
	ERR_FAIL_COND_V_MSG(!pack.name.is_valid_filename() || pack.name.contains("..") || pack.name == "." || pack.name.to_lower() == "engine" || pack.name == "__main__", ERR_INVALID_DATA, "Invalid WeChat subpackage name.");
	pack.roots = p_definition.get("roots", p_definition.get("owned_source_roots", PackedStringArray()));
	pack.dependencies = p_definition.get("dependencies", PackedStringArray());
	ERR_FAIL_COND_V(pack.roots.is_empty(), ERR_INVALID_DATA);
	for (int i = 0; i < pack.roots.size(); ++i) {
		String &root = pack.roots.write[i];
		root = root.trim_suffix("/");
		ERR_FAIL_COND_V(!root.begins_with("res://") || root.simplify_path() != root, ERR_INVALID_DATA);
		for (const Pack &other : packs) {
			ERR_FAIL_COND_V(other.name.nocasecmp_to(pack.name) == 0 || other.roots.has(root), ERR_ALREADY_EXISTS);
		}
	}
	packs.push_back(pack);
	return OK;
}

Error WeChatPacks::_load_profile() {
	if (!FileAccess::exists(PROFILE_PATH)) {
		const Variant previous = JSON::parse_string(FileAccess::get_file_as_string(MANIFEST_PATH));
		ERR_FAIL_COND_V_MSG(previous.get_type() != Variant::DICTIONARY, ERR_FILE_NOT_FOUND, "Missing subpack profile and manifest.");
		const Array entries = Dictionary(previous).get("packs", Array());
		for (const Dictionary entry : entries) {
			RETURN_IF_ERROR(_add_pack(entry));
		}
		return OK;
	}

	// Read the add-on's text resource without loading its editor GDExtension.
	VariantParser::StreamFile stream;
	stream.f = FileAccess::open(PROFILE_PATH, FileAccess::READ);
	ERR_FAIL_COND_V(stream.f.is_null(), ERR_FILE_CANT_OPEN);
	int line = 1;
	String error;
	Dictionary definition;
	bool in_pack = false;
	while (true) {
		VariantParser::Tag tag;
		String key;
		Variant value;
		const Error err = VariantParser::parse_tag_assign_eof(&stream, line, error, tag, key, value);
		ERR_FAIL_COND_V_MSG(err != OK && err != ERR_FILE_EOF, ERR_PARSE_ERROR, vformat("Subpack profile line %d: %s", line, error));
		if (err == ERR_FILE_EOF || !tag.name.is_empty()) {
			if (in_pack && bool(definition.get("enabled", true))) {
				RETURN_IF_ERROR(_add_pack(definition));
			}
			if (err == ERR_FILE_EOF || tag.name == "resource") {
				break;
			}
			in_pack = tag.name == "sub_resource" && tag.fields.has("type") && tag.fields["type"] == "SubpackPackDefinition";
			definition.clear();
		} else if (in_pack) {
			definition[key] = value;
		}
	}
	return OK;
}

void WeChatPacks::_protect(const String &p_path, const String &p_reason, const String &p_label) {
	if (!p_path.is_empty()) {
		protected_files.insert(p_path);
		Dictionary item;
		item["path"] = p_path;
		item["reason"] = p_reason;
		item["label"] = p_label;
		Dictionary policy = manifest["main_pack_policy"];
		Array list = policy["protected_files"];
		list.push_back(item);
		policy["protected_count"] = list.size();
	}
}

Error WeChatPacks::begin(const Ref<EditorExportPreset> &p_preset, const String &p_staging, double p_min_duration) {
	staging = p_staging;
	preset = p_preset;
	split_audio = preset->get("subpack/wechat_native_audio_enabled");
	min_duration = MAX(0.0, p_min_duration);
	ffmpeg = preset->get("subpack/wechat_ffmpeg_path");
	if (!bool(preset->get("subpack/enabled"))) {
		return OK;
	}
	RETURN_IF_ERROR(_load_profile());
	ERR_FAIL_COND_V_MSG(packs.is_empty(), ERR_INVALID_DATA, "No enabled packs in the subpack profile.");

	HashSet<String> resolved;
	while (resolved.size() < (uint32_t)packs.size()) {
		const uint32_t before = resolved.size();
		for (const Pack &pack : packs) {
			bool ready = true;
			for (const String &dep : pack.dependencies) {
				if (!resolved.has(dep)) {
					ready = false;
					break;
				}
			}
			if (ready) {
				resolved.insert(pack.name);
			}
		}
		ERR_FAIL_COND_V_MSG(resolved.size() == before, ERR_INVALID_DATA, "Missing or cyclic subpackage dependency.");
	}

	manifest["version"] = "2";
	manifest["profile_name"] = U"默认配置";
	manifest["generated_at"] = Time::get_singleton()->get_datetime_string_from_system(false, true);
	manifest["mode"] = "minigame";
	manifest["cache_budget_mb"] = 45;
	manifest["delivery"] = "local_remote";
	manifest["pack_file_extension"] = ".bin";
	manifest["pack_path_base"] = "manifest_dir";
	Dictionary policy;
	policy["protected_files"] = Array();
	manifest["main_pack_policy"] = policy;
	_protect(PROFILE_PATH, "plugin_config", U"固定分包配置");
	_protect(MANIFEST_PATH, "manifest", U"分包清单");
	_protect("res://addons/godot_subpack", "editor_plugin", U"编辑器插件");
	_protect("res://addons/godot_subpack_runtime", "runtime_addon", U"运行时加载器");
	_protect(ResourceUID::ensure_path(GLOBAL_GET("application/run/main_scene")), "main_scene", U"主场景");
	LocalVector<StringName> classes;
	ScriptServer::get_global_class_list(classes);
	for (const StringName &name : classes) {
		const String path = ScriptServer::get_global_class_path(name);
		_protect(path, "global_class", path);
	}
	for (const KeyValue<StringName, ProjectSettings::AutoloadInfo> &autoload : ProjectSettings::get_singleton()->get_autoload_list()) {
		_protect(autoload.value.path, "autoload", autoload.key);
	}

	for (int i = 0; i < packs.size(); ++i) {
		Pack &pack = packs.write[i];
		const String dir = "subpackages/" + pack.name;
		RETURN_IF_ERROR(DirAccess::make_dir_recursive_absolute(staging.path_join(dir)));
		const String path = dir.path_join(pack.name + ".bin");
		pack.writer.instantiate();
		if (preset->get_enc_pck()) {
			const Vector<uint8_t> key = preset->resolve_script_encryption_key();
			RETURN_IF_ERROR(pack.writer->pck_start(staging.path_join(path), 32, String::hex_encode_buffer(key.ptr(), key.size()), preset->get_enc_directory()));
		} else {
			RETURN_IF_ERROR(pack.writer->pck_start(staging.path_join(path)));
		}
		files.push_back(path);
		RETURN_IF_ERROR(put_text(staging.path_join(dir).path_join("game.js"), ""));
		files.push_back(dir.path_join("game.js"));
	}
	return OK;
}

Error WeChatPacks::_add_audio(const String &p_path, const String &p_pack) {
	const Ref<AudioStream> stream = ResourceLoader::load(p_path);
	ERR_FAIL_COND_V(stream.is_null(), ERR_CANT_OPEN);
	double length = stream->get_length();
#ifdef MODULE_MP3_ENABLED
	// Match 4.7's gapless playback duration. Newer AudioStreamMP3 versions
	// include encoder delay and padding when counting frames for their seek table.
	Ref<AudioStreamMP3> mp3 = stream;
	if (mp3.is_valid()) {
		const Vector<uint8_t> data = mp3->get_data();
		drmp3 decoder;
		ERR_FAIL_COND_V(!drmp3_init_memory(&decoder, data.ptr(), data.size(), nullptr), ERR_FILE_CORRUPT);
		if (decoder.sampleRate > 0) {
			length = float(drmp3_get_pcm_frame_count(&decoder)) / decoder.sampleRate;
		}
		drmp3_uninit(&decoder);
	}
#endif
	if (length < min_duration) {
		return OK;
	}
	String input = ProjectSettings::get_singleton()->globalize_path(p_path);
	const String extension = p_path.get_extension().to_lower();
	const String codec = extension == "wav" ? "wav" : "mp3";
	if (extension == "ogg") {
		const String converted = staging.path_join("converted.mp3");
		const List<String> args = { "-nostdin", "-v", "error", "-y", "-i", input, "-vn", "-codec:a", "libmp3lame", "-q:a", "2", converted };
		int status = -1;
		String output;
		const Error err = OS::get_singleton()->execute(ffmpeg, args, &output, &status, true);
		ERR_FAIL_COND_V_MSG(err != OK || status != 0, ERR_CANT_CREATE, vformat("Cannot convert %s to native audio with FFmpeg: %s", p_path, output));
		input = converted;
	}
	const String hash = FileAccess::get_sha256(input);
	ERR_FAIL_COND_V(hash.is_empty(), ERR_FILE_CANT_READ);
	const ResourceUID::ID id = ResourceLoader::get_resource_uid(p_path);
	const String uid = ResourceUID::get_singleton()->id_to_text(id);
	aliases[p_path] = hash;
	if (id != ResourceUID::INVALID_ID) {
		aliases[uid] = hash;
	}
	if (!assets.has(hash)) {
		String folder = "native_audio";
		if (!p_pack.is_empty()) {
			const Dictionary pkg = package_entry(p_pack);
			folder = String(pkg["root"]).path_join(folder);
			if (!audio_packages.has(pkg)) {
				audio_packages.push_back(pkg);
			}
		}
		const String src = folder.path_join(hash + "." + codec);
		RETURN_IF_ERROR(DirAccess::make_dir_recursive_absolute(staging.path_join(folder)));
		RETURN_IF_ERROR(DirAccess::copy_absolute(input, staging.path_join(src)));
		files.push_back(src);
		Dictionary asset;
		asset["src"] = src;
		asset["codec"] = codec;
		asset["size_bytes"] = FileAccess::get_size(input);
		asset["duration_seconds"] = length;
		asset["subpackage"] = p_pack;
		assets[hash] = asset;
	}

	// Keep resource identity and duration while removing the encoded payload
	// from the PCK. The Web audio driver recognizes this same 4.7 metadata.
	Dictionary meta;
	meta["source_path"] = p_path;
	meta["source_uid"] = uid;
	meta["content_hash"] = hash;
	meta["codec"] = codec;
	meta["length"] = length;
	Ref<AudioStreamWAV> stub;
	stub.instantiate();
	stub->set_mix_rate(1);
	stub->set_data(Vector<uint8_t>{ 0 });
	if (stream->has_loop()) {
		stub->set_loop_mode(AudioStreamWAV::LOOP_FORWARD);
		stub->set_loop_end(1);
	}
	stub->set_meta(SNAME("_godot_minigame_native_audio"), meta);
	const String tmp = staging.path_join("audio.res");
	RETURN_IF_ERROR(ResourceSaver::save(stub, tmp));
	Error err;
	placeholders.insert(p_path, FileAccess::get_file_as_bytes(tmp, &err));
	return err;
}

Error WeChatPacks::route(EditorExportPlatform::SaveFileInfo &r_info, Vector<uint8_t> &r_data, bool &r_consumed) {
	const String &source = r_info.source_path;
	r_consumed = false;
	if (r_info.path == "res://project.binary") {
		return _finish_packs();
	}
	if (has_manifest() && (source == MANIFEST_PATH || source == PROFILE_PATH)) {
		r_consumed = true;
		return OK;
	}
	int owner = -1;
	int longest = 0;
	if (!protected_files.has(source) && !source.begins_with("res://addons/godot_subpack_runtime/")) {
		for (int i = 0; i < packs.size(); ++i) {
			for (const String &root : packs[i].roots) {
				if (root.length() > longest && (source == root || source.begins_with(root + "/"))) {
					owner = i;
					longest = root.length();
				}
			}
		}
	}
	if (split_audio) {
		const String ext = source.get_extension().to_lower();
		if ((ext == "mp3" || ext == "wav" || ext == "ogg") && !checked_audio.has(source)) {
			checked_audio.insert(source);
			RETURN_IF_ERROR(_add_audio(source, owner >= 0 ? packs[owner].name : String()));
		}
		if (placeholders.has(source)) {
			const String stub_path = "res://.godot/imported/" + source.md5_text() + ".res";
			if (r_info.path == source + ".import") {
				Ref<ConfigFile> config;
				config.instantiate();
				RETURN_IF_ERROR(config->parse(String::utf8((const char *)r_data.ptr(), r_data.size())));
				config->set_value("remap", "type", "AudioStreamWAV");
				config->set_value("remap", "path", stub_path);
				r_data = config->encode_to_text().to_utf8_buffer();
			} else {
				r_info.path = stub_path;
				r_data = placeholders[source];
			}
		}
	}
	if (owner < 0) {
		return OK;
	}
	Pack &pack = packs.write[owner];
	const bool encrypt = preset->get_enc_pck() && matches_filter(preset->get_enc_in_filters(), r_info.path) && !matches_filter(preset->get_enc_ex_filters(), r_info.path);
	RETURN_IF_ERROR(pack.writer->add_file_from_buffer(r_info.path, r_data, encrypt));
	pack.files++;
	// The 4.7 plugin also leaves GDScript bytecode and its remaps in the main
	// pack. Preloads must resolve even before wx.loadSubpackage completes.
	r_consumed = source.get_extension() != "gd";
	return OK;
}

Error WeChatPacks::_finish_packs() {
	Array entries;
	for (int i = 0; i < packs.size(); ++i) {
		Pack &pack = packs.write[i];
		ERR_FAIL_COND_V_MSG(pack.files == 0, ERR_INVALID_DATA, vformat("Subpackage '%s' has no exported files. Check the profile roots and export filters.", pack.name));
		RETURN_IF_ERROR(pack.writer->flush());
		pack.writer.unref();
		Dictionary entry = describe_pack(pack.name, staging, "subpackages/" + pack.name + "/" + pack.name + ".bin");
		entry["dependencies"] = pack.dependencies;
		entry["owned_source_roots"] = pack.roots;
		entry["owned_exported_paths"] = Array();
		entries.push_back(entry);
	}
	manifest["packs"] = entries;
	finished = true;
	return OK;
}

Vector<uint8_t> WeChatPacks::get_manifest() const {
	return JSON::stringify(manifest, "\t").to_utf8_buffer();
}

Error WeChatPacks::finish(const String &p_main, Dictionary &r_game, const Array &p_previous) {
	ERR_FAIL_COND_V(!finished, ERR_BUG);
	Array packages;
	for (const Dictionary pkg : Array(r_game["subpackages"])) {
		const String name = pkg.get("name", "");
		const String root = String(pkg.get("root", "")).trim_suffix("/");
		if (p_previous.has(name) && root == "subpackages/" + name) {
			continue;
		}
		for (const Pack &pack : packs) {
			ERR_FAIL_COND_V_MSG(name == pack.name || root == "subpackages/" + pack.name, ERR_ALREADY_EXISTS, "A manual subpackage conflicts with the export profile.");
		}
		packages.push_back(pkg);
	}
	Array managed;
	for (const Pack &pack : packs) {
		packages.push_back(package_entry(pack.name));
		managed.push_back(pack.name);
	}
	r_game["subpackages"] = packages;
	if (has_manifest()) {
		manifest["main_pack"] = describe_pack("__main__", staging, p_main);
		RETURN_IF_ERROR(DirAccess::make_dir_recursive_absolute(staging.path_join("subpacks")));
		RETURN_IF_ERROR(put_text(staging.path_join("subpacks/subpack_manifest.json"), JSON::stringify(manifest, "\t")));
		files.push_back("subpacks/subpack_manifest.json");
	}
	Dictionary ownership;
	ownership["format"] = "godot_subpack_minigame_template";
	ownership["version"] = 1;
	ownership["subpackages"] = managed;
	RETURN_IF_ERROR(put_text(staging.path_join(".godot-subpack-managed.json"), JSON::stringify(ownership, "\t")));
	files.push_back(".godot-subpack-managed.json");

	Dictionary audio;
	audio["version"] = 1;
	audio["assets"] = assets;
	audio["aliases"] = aliases;
	audio["subpackages"] = audio_packages;
	const String json = JSON::stringify(audio, "\t");
	RETURN_IF_ERROR(put_text(staging.path_join("native-audio-manifest.json"), json));
	RETURN_IF_ERROR(put_text(staging.path_join("native-audio-manifest.js"), "GameGlobal.__godotMinigameNativeAudioManifest = " + json + ";\n"));
	files.push_back("native-audio-manifest.json");
	files.push_back("native-audio-manifest.js");
	return OK;
}
