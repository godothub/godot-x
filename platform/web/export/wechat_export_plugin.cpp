/**************************************************************************/
/*  wechat_export_plugin.cpp                                              */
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

#include "wechat_export_plugin.h"

#include "wechat_packs.h"
#include "wechat_svg.gen.h"

#include "core/config/project_settings.h"
#include "core/io/dir_access.h"
#include "core/io/json.h"
#include "core/io/zip_io.h"
#include "core/os/os.h"
#include "core/version.h"
#include "editor/editor_node.h"
#include "editor/themes/editor_scale.h"
#include "scene/resources/image_texture.h"

#include "modules/modules_enabled.gen.h"
#include "modules/svg/image_loader_svg.h"

namespace {

// These names are serialized in export_presets.cfg by the original GodotHub add-on.
constexpr const char32_t *APP_ID = U"微信小游戏/游戏_AppID";
constexpr const char32_t *PROJECT_NAME = U"微信小游戏/小游戏项目名";
constexpr const char32_t *ORIENTATION = U"微信小游戏/游戏方向";
constexpr const char32_t *BACKGROUND = U"资源信息/启动封面背景图";
constexpr const char32_t *LOGO = U"资源信息/启动封面logo";
constexpr const char32_t *AUDIO_SECONDS = U"音频设置/长音频原生播放阈值（秒）";
constexpr const char32_t *AUDIO_MIB = U"音频设置/原生音频缓存上限（MiB）";

struct WeChatTemplate {
	Ref<FileAccess> file;
	unzFile zip = nullptr;

	Error open(const String &p_path, bool p_debug) {
		zlib_filefunc64_def io = zipio_create_io(&file);
		zip = unzOpen2_64(p_path.utf8().get_data(), &io);
		if (!zip) {
			return ERR_FILE_CANT_OPEN;
		}
		Vector<uint8_t> data;
		RETURN_IF_ERROR(read("wechat.version", data, 128));
		const String version = String::utf8((const char *)data.ptr(), data.size());
		const String prefix = String("2:" GODOT_VERSION_BRANCH ":") + (p_debug ? "template_debug:" : "template_release:");
		if (version != prefix + "glx-4.7.0.8") {
			return ERR_FILE_UNRECOGNIZED;
		}
		return OK;
	}

	Error read(const String &p_name, Vector<uint8_t> &r_data, uint64_t p_limit = 256 * 1024 * 1024) {
		unz_file_info64 info;
		if (godot_unzip_locate_file(zip, p_name) != UNZ_OK || unzGetCurrentFileInfo64(zip, &info, nullptr, 0, nullptr, 0, nullptr, 0) != UNZ_OK || !info.uncompressed_size || info.uncompressed_size > p_limit) {
			return ERR_FILE_CORRUPT;
		}
		RETURN_IF_ERROR(r_data.resize(info.uncompressed_size));
		if (unzOpenCurrentFile(zip) != UNZ_OK) {
			return ERR_FILE_CORRUPT;
		}
		const int bytes = unzReadCurrentFile(zip, r_data.ptrw(), r_data.size());
		const int status = unzCloseCurrentFile(zip);
		return bytes == r_data.size() && status == UNZ_OK ? OK : ERR_FILE_CORRUPT;
	}

	~WeChatTemplate() {
		if (zip) {
			unzClose(zip);
		}
	}
};

Error read_config(const String &p_path, Dictionary &r_config) {
	if (!FileAccess::exists(p_path)) {
		return OK;
	}
	Error err;
	const String text = FileAccess::get_file_as_string(p_path, &err);
	RETURN_IF_ERROR(err);
	const Variant value = JSON::parse_string(text);
	ERR_FAIL_COND_V_MSG(value.get_type() != Variant::DICTIONARY, ERR_PARSE_ERROR, vformat("Invalid Mini Game configuration: %s", p_path));
	r_config = value;
	return OK;
}

Error write_config(const String &p_path, const Dictionary &p_content, bool p_script = false) {
	Error err;
	Ref<FileAccess> f = FileAccess::open(p_path, FileAccess::WRITE, &err);
	RETURN_IF_ERROR(err);
	const String json = JSON::stringify(p_content, "\t");
	return f->store_string(p_script ? "module.exports = " + json + ";\n" : json + "\n") ? OK : ERR_FILE_CANT_WRITE;
}

Error merge_engine_package(Dictionary &r_game) {
	const Variant packages = r_game.get("subpackages", Array());
	ERR_FAIL_COND_V(packages.get_type() != Variant::ARRAY, ERR_INVALID_DATA);
	Array subpackages = packages;
	bool found = false;
	for (const Variant &value : subpackages) {
		ERR_FAIL_COND_V(value.get_type() != Variant::DICTIONARY, ERR_INVALID_DATA);
		Dictionary entry = value;
		const bool engine_root = String(entry.get("root", "")).trim_suffix("/") == "engine";
		if (engine_root || entry.get("name", "") == "engine") {
			ERR_FAIL_COND_V_MSG(found || !engine_root || entry.get("name", "engine") != "engine", ERR_INVALID_DATA, "Conflicting engine subpackage in game.json.");
			entry["name"] = "engine";
			found = true;
		}
	}
	if (found) {
		return OK;
	}
	Dictionary engine;
	engine["name"] = "engine";
	engine["root"] = "engine/";
	subpackages.push_back(engine);
	r_game["subpackages"] = subpackages;
	return OK;
}

bool is_safe_output(const Ref<DirAccess> &p_dir, const String &p_file) {
	if (p_file.is_absolute_path() || p_file.contains("\\") || p_file.contains(":") || p_file.simplify_path() != p_file || p_file.begins_with("../")) {
		return false;
	}
	String path;
	for (const String &part : p_file.split("/")) {
		if (!part.is_valid_filename() || part == "." || part == "..") {
			return false;
		}
		path = path.path_join(part);
		if (p_dir->is_link(path)) {
			return false;
		}
	}
	return true;
}

bool is_managed_payload(const String &p_path) {
	if (p_path == "subpacks/subpack_manifest.json") {
		return true;
	}
	const Vector<String> parts = p_path.split("/");
	if (parts.size() == 3 && parts[0] == "subpackages" && (parts[2] == parts[1] + ".bin" || parts[2] == "game.js")) {
		return true;
	}
	const bool audio = (parts.size() == 2 && parts[0] == "native_audio") || (parts.size() == 4 && parts[0] == "subpackages" && parts[2] == "native_audio");
	return audio && (p_path.ends_with(".mp3") || p_path.ends_with(".wav")) && p_path.get_file().get_basename().length() == 64 && p_path.get_file().get_basename().is_valid_hex_number(false);
}

// Migrate only the unmodified scripts from the initial local-template preview.
bool is_preview_script(const String &p_path, const String &p_hash) {
	return (p_path == "game.js" && p_hash == "07f85ffed19d25df6f88fb03a94694920dddc031662dbcd6c9e44be1b3657a31") ||
			(p_path == "game.js" && p_hash == "3d261bdd61a8a8ef4f31e1d5ae330a110bec526ce74e67fb37cf7cf47a0908dd") ||
			(p_path == "game.js" && p_hash == "64475729d08d2361f1907b5a601f1875e3282eb33d27a68a6146aa3d7c588459") ||
			(p_path == "engine/game.js" && p_hash == "53dc1b5d995d43e21c2bd798ceba4c4a443f76b422ecdaa9f2ef3af13e8e68a7") ||
			(p_path == "godot-loader.js" && p_hash == "059ecd3f945e0c30f436814d78e6ae63aa62edd6298aa19158474a867aa97277") ||
			(p_path == "weapp-adapter.js" && p_hash == "ee6990fe891af870daa96df3c99c938c34560c373b85398b1e0d5cf4077cf400");
}

} // namespace

void EditorExportPlatformWeChat::initialize() {
	if (EditorNode::get_singleton()) {
		Ref<Image> image;
		image.instantiate();
		ImageLoaderSVG::create_image_from_string(image, _web_wechat_svg, EDSCALE, !Math::is_equal_approx(Math::round(EDSCALE), EDSCALE), HashMap<Color, Color>());
		logo = ImageTexture::create_from_image(image);
	}
}

Ref<Texture2D> EditorExportPlatformWeChat::get_logo() const {
	return logo;
}

void EditorExportPlatformWeChat::get_platform_features(List<String> *r_features) const {
	r_features->push_back("web");
	r_features->push_back("wechat");
	r_features->push_back("minigame");
	r_features->push_back("wxgame");
}

void EditorExportPlatformWeChat::get_preset_features(const Ref<EditorExportPreset> &p_preset, List<String> *r_features) const {
	r_features->push_back("wasm");
	r_features->push_back("wasm32");
	r_features->push_back("nothreads");
	r_features->push_back("web_noextensions");
}

void EditorExportPlatformWeChat::get_export_options(List<ExportOption> *r_options) const {
	r_options->push_back(ExportOption(PropertyInfo(Variant::STRING, APP_ID), "touristappid"));
	r_options->push_back(ExportOption(PropertyInfo(Variant::STRING, PROJECT_NAME), "GodotMiniGame"));
	r_options->push_back(ExportOption(PropertyInfo(Variant::STRING, ORIENTATION, PROPERTY_HINT_ENUM, "portrait,landscape"), "portrait"));
	r_options->push_back(ExportOption(PropertyInfo(Variant::STRING, BACKGROUND, PROPERTY_HINT_FILE, "*.png,*.jpg,*.jpeg"), ""));
	r_options->push_back(ExportOption(PropertyInfo(Variant::STRING, LOGO, PROPERTY_HINT_FILE, "*.png,*.jpg,*.jpeg"), ""));
	r_options->push_back(ExportOption(PropertyInfo(Variant::FLOAT, AUDIO_SECONDS, PROPERTY_HINT_RANGE, "0,60,0.1,or_greater,suffix:s"), 3.0));
	r_options->push_back(ExportOption(PropertyInfo(Variant::INT, AUDIO_MIB, PROPERTY_HINT_RANGE, "1,64,1,or_greater,suffix:MiB"), 8));
	r_options->push_back(ExportOption(PropertyInfo(Variant::BOOL, "subpack/enabled"), FileAccess::exists("res://subpacks/subpack_profile.tres")));
	r_options->push_back(ExportOption(PropertyInfo(Variant::BOOL, "subpack/wechat_native_audio_enabled"), false));
	r_options->push_back(ExportOption(PropertyInfo(Variant::FLOAT, "subpack/wechat_native_audio_min_duration_seconds", PROPERTY_HINT_RANGE, "0,60,0.1,or_greater,suffix:s"), 3.0));
	r_options->push_back(ExportOption(PropertyInfo(Variant::STRING, "subpack/wechat_ffmpeg_path", PROPERTY_HINT_GLOBAL_FILE), "ffmpeg"));
	r_options->push_back(ExportOption(PropertyInfo(Variant::STRING, "custom_template/debug", PROPERTY_HINT_GLOBAL_FILE, "*.zip"), ""));
	r_options->push_back(ExportOption(PropertyInfo(Variant::STRING, "custom_template/release", PROPERTY_HINT_GLOBAL_FILE, "*.zip"), ""));
}

List<String> EditorExportPlatformWeChat::get_binary_extensions(const Ref<EditorExportPreset> &p_preset) const {
	List<String> extensions;
	extensions.push_back("bin");
	return extensions;
}

String EditorExportPlatformWeChat::_find_template(const Ref<EditorExportPreset> &p_preset, bool p_debug) const {
	const String custom = String(p_preset->get(p_debug ? "custom_template/debug" : "custom_template/release")).strip_edges();
	if (!custom.is_empty()) {
		return FileAccess::exists(custom) ? custom : String();
	}
	const String filename = p_debug ? "wechat_debug.zip" : "wechat_release.zip";
	const String adjacent = OS::get_singleton()->get_executable_path().get_base_dir().path_join(filename);
	return FileAccess::exists(adjacent) ? adjacent : find_export_template(filename);
}

bool EditorExportPlatformWeChat::has_valid_export_configuration(const Ref<EditorExportPreset> &p_preset, String &r_error, bool &r_missing_templates, bool p_debug) const {
	// The official template manager cannot download a custom Godot-X template.
	r_missing_templates = false;
	// The dialog checks availability before the debug checkbox is chosen.
	if (_find_template(p_preset, p_debug).is_empty() && _find_template(p_preset, !p_debug).is_empty()) {
		r_error += TTR("Build a local WeChat template with SCons (platform=web wechat=yes) and place wechat_debug.zip or wechat_release.zip beside the editor.") + "\n";
		return false;
	}
	return true;
}

bool EditorExportPlatformWeChat::has_valid_project_configuration(const Ref<EditorExportPreset> &p_preset, String &r_error) const {
#ifdef MODULE_MONO_ENABLED
	r_error += TTR("WeChat Mini Game export requires a non-.NET editor.") + "\n";
	return false;
#endif
	const String orientation = p_preset->get(String(ORIENTATION));
	if (orientation != "portrait" && orientation != "landscape") {
		r_error += TTR("Select portrait or landscape for the Mini Game.") + "\n";
		return false;
	}
	if (String(p_preset->get(String(APP_ID))).strip_edges().is_empty() || String(p_preset->get(String(PROJECT_NAME))).strip_edges().is_empty()) {
		r_error += TTR("Enter the Mini Game AppID and project name.") + "\n";
		return false;
	}
	for (const String &key : { String(BACKGROUND), String(LOGO) }) {
		const String image = p_preset->get(key);
		const String extension = image.get_extension().to_lower();
		if (!image.is_empty() && (!FileAccess::exists(image) || (extension != "png" && extension != "jpg" && extension != "jpeg"))) {
			r_error += vformat(TTR("Invalid loading image: \"%s\"."), image) + "\n";
			return false;
		}
	}
	return true;
}

Error EditorExportPlatformWeChat::_route_file(const Ref<EditorExportPreset> &p_preset, void *p_userdata, const SaveFileInfo &p_info, const Vector<uint8_t> &p_data) {
	EditorExportPlatformWeChat *platform = Object::cast_to<EditorExportPlatformWeChat>(p_preset->get_platform().ptr());
	ERR_FAIL_NULL_V(platform, ERR_BUG);
	WeChatPacks *packs = platform->active_packs;
	ERR_FAIL_NULL_V(packs, ERR_BUG);
	SaveFileInfo info = p_info;
	Vector<uint8_t> data = p_data;
	bool consumed = false;
	RETURN_IF_ERROR(packs->route(info, data, consumed));
	if (consumed) {
		return OK;
	}
	if (info.path == "res://project.binary" && packs->has_manifest()) {
		SaveFileInfo manifest = info;
		manifest.path = "res://subpacks/subpack_manifest.json";
		manifest.source_path = manifest.path;
		RETURN_IF_ERROR(_save_pack_file(p_preset, p_userdata, manifest, packs->get_manifest()));
	}
	return _save_pack_file(p_preset, p_userdata, info, data);
}

Error EditorExportPlatformWeChat::_export_game(const Ref<EditorExportPreset> &p_preset, bool p_debug, const String &p_dir, const String &p_template) {
	WeChatTemplate package;
	Error err = package.open(p_template, p_debug);
	if (err != OK) {
		add_message(EXPORT_MESSAGE_ERROR, TTR("Export"), vformat(TTR("Invalid or incompatible WeChat template: \"%s\"."), p_template));
		return err;
	}

	Ref<DirAccess> staging = DirAccess::create_temp("godot_wechat", false, &err);
	RETURN_IF_ERROR(err);
	const String dir = staging->get_current_dir();
	RETURN_IF_ERROR(staging->make_dir("engine"));
	RETURN_IF_ERROR(staging->make_dir("images"));
	Vector<String> files;
	for (const String &name : Vector<String>{ U"使用前阅读.md", U"小游戏工程说明.md", "images/background.jpg.import", "images/logo.png.import", "game.js", "weapp-adapter.js", "godot-loader.js", "glx-config.js", "engine/game.js", "engine/godot-sdk.js", "engine/godot.js", "engine/godot.wasm.br", "images/background.jpg", "images/logo.png", "godot-runtime-license.txt", "game.json", "project.config.json", "project.private.config.json", ".eslintrc.js" }) {
		Vector<uint8_t> data;
		RETURN_IF_ERROR(package.read(name, data));
		Ref<FileAccess> file = FileAccess::open(dir.path_join(name), FileAccess::WRITE, &err);
		RETURN_IF_ERROR(err);
		ERR_FAIL_COND_V(!file->store_buffer(data), ERR_FILE_CANT_WRITE);
		files.push_back(name);
	}

	Dictionary previous;
	Dictionary managed;
	RETURN_IF_ERROR(read_config(p_dir.path_join(".godot-x-managed.json"), previous));
	RETURN_IF_ERROR(read_config(p_dir.path_join(".godot-subpack-managed.json"), managed));
	const String project_name = String(p_preset->get(String(PROJECT_NAME))).strip_edges();
	for (const String &name : { "project.config.json", "project.private.config.json" }) {
		Dictionary project;
		RETURN_IF_ERROR(read_config(dir.path_join(name), project));
		Dictionary custom;
		RETURN_IF_ERROR(read_config(p_dir.path_join(name), custom));
		Dictionary settings = project.get("setting", Dictionary());
		if (custom.has("setting")) {
			ERR_FAIL_COND_V(custom["setting"].get_type() != Variant::DICTIONARY, ERR_INVALID_DATA);
			settings.merge(custom["setting"], true);
		}
		project.merge(custom, true);
		// DevTools' ES5 transform inserts SWC/Babel helpers that the engine
		// subpackage cannot resolve. Also migrate re-exports and private overrides.
		for (const String &option : { "es6", "enhance" }) {
			if (name == "project.config.json" || settings.has(option)) {
				settings[option] = false;
			}
		}
		project["setting"] = settings;
		if (name == "project.private.config.json" && project.has("compileType")) {
			project["compileType"] = "game";
		}
		if (name == "project.config.json") {
			project["compileType"] = "game";
			project["appid"] = String(p_preset->get(String(APP_ID))).strip_edges();
			project["isGameTourist"] = project["appid"] == "touristappid";
		}
		project["projectname"] = project_name;
		RETURN_IF_ERROR(write_config(dir.path_join(name), project));
	}

	Dictionary game;
	Dictionary custom;
	RETURN_IF_ERROR(read_config(dir.path_join("game.json"), game));
	RETURN_IF_ERROR(read_config(p_dir.path_join("game.json"), custom));
	game.merge(custom, true);
	game["deviceOrientation"] = p_preset->get(String(ORIENTATION));
	RETURN_IF_ERROR(merge_engine_package(game));

	Dictionary config;
	config["glx"] = true;
	config["audioSeconds"] = MAX(0.0, double(p_preset->get(String(AUDIO_SECONDS))));
	config["audioBytes"] = CLAMP(int64_t(p_preset->get(String(AUDIO_MIB))), int64_t(1), int64_t(2048)) * 1024 * 1024;
	for (const String &key : { String(BACKGROUND), String(LOGO) }) {
		const String source = p_preset->get(key);
		const String label = key == BACKGROUND ? "background" : "logo";
		String dest = key == BACKGROUND ? "images/background.jpg" : "images/logo.png";
		if (!source.is_empty()) {
			dest = "images/" + label + "." + source.get_extension().to_lower();
			RETURN_IF_ERROR(DirAccess::copy_absolute(source, dir.path_join(dest)));
			if (!files.has(dest)) {
				files.push_back(dest);
			}
		}
		config[label] = dest;
	}
	RETURN_IF_ERROR(write_config(dir.path_join("game-config.js"), config, true));
	files.push_back("game-config.js");

	Ref<FileAccess> audio_config = FileAccess::open(dir.path_join("native-audio-config.js"), FileAccess::WRITE, &err);
	RETURN_IF_ERROR(err);
	// Limit subpack exports to prepackaged long tracks. Short effects stay on Web Audio.
	const String threshold = bool(p_preset->get("subpack/enabled")) ? "9007199254740991" : String::num(config["audioSeconds"]);
	ERR_FAIL_COND_V(!audio_config->store_line("GameGlobal.__godotMinigameNativeAudioMinDurationSeconds = " + threshold + ";"), ERR_FILE_CANT_WRITE);
	ERR_FAIL_COND_V(!audio_config->store_line("GameGlobal.__godotMinigameNativeAudioCacheLimitBytes = " + itos(config["audioBytes"]) + ";"), ERR_FILE_CANT_WRITE);
	audio_config.unref();
	files.push_back("native-audio-config.js");

	const String pack = "engine/empty-tips.bin";
	WeChatPacks packs;
	RETURN_IF_ERROR(packs.begin(p_preset, dir, p_preset->get("subpack/wechat_native_audio_min_duration_seconds")));
	ERR_FAIL_COND_V(active_packs, ERR_BUSY);
	active_packs = &packs;
	err = save_pack(p_preset, p_debug, dir.path_join(pack), nullptr, _route_file);
	active_packs = nullptr;
	RETURN_IF_ERROR(err);
	files.push_back(pack);
	RETURN_IF_ERROR(packs.finish(pack, game, managed.get("subpackages", Array())));
	files.append_array(packs.files);
	RETURN_IF_ERROR(write_config(dir.path_join("game.json"), game));

	RETURN_IF_ERROR(DirAccess::make_dir_recursive_absolute(p_dir));
	Ref<DirAccess> output = DirAccess::open(p_dir, &err);
	RETURN_IF_ERROR(err);
	Dictionary owned;
	Vector<String> publish;
	for (const String &path : files) {
		ERR_FAIL_COND_V(!is_safe_output(output, path), ERR_FILE_BAD_PATH);
		const String dest = p_dir.path_join(path);
		const bool editable = path.ends_with(".md") || path.ends_with(".import") || path == "game.js" || path.ends_with("/game.js") || path == "glx-config.js" || path == ".eslintrc.js" || path == "godot-loader.js" || path == "weapp-adapter.js";
		if (editable && FileAccess::exists(dest)) {
			const String current = FileAccess::get_sha256(dest);
			if (current != String(previous.get(path, "")) && !is_preview_script(path, current)) {
				continue;
			}
		}
		if (editable || is_managed_payload(path)) {
			owned[path] = FileAccess::get_sha256(dir.path_join(path));
		}
		publish.push_back(path);
	}
	RETURN_IF_ERROR(write_config(dir.path_join(".godot-x-managed.json"), owned));
	ERR_FAIL_COND_V(!is_safe_output(output, ".godot-x-managed.json"), ERR_FILE_BAD_PATH);
	publish.push_back(".godot-x-managed.json");
	for (const String &path : publish) {
		if (!path.get_base_dir().is_empty()) {
			RETURN_IF_ERROR(output->make_dir_recursive(path.get_base_dir()));
		}
		RETURN_IF_ERROR(DirAccess::copy_absolute(dir.path_join(path), p_dir.path_join(path)));
	}
	// Delete only unchanged outputs previously generated by this exporter.
	for (const Variant &key : previous.keys()) {
		const String path = key;
		if (!files.has(path) && is_managed_payload(path) && is_safe_output(output, path) && FileAccess::exists(p_dir.path_join(path)) && FileAccess::get_sha256(p_dir.path_join(path)) == String(previous[path])) {
			RETURN_IF_ERROR(output->remove(path));
		}
	}
	return OK;
}

Error EditorExportPlatformWeChat::export_project(const Ref<EditorExportPreset> &p_preset, bool p_debug, const String &p_path, BitField<DebugFlags> p_flags, bool p_notify) {
	ExportNotifier notifier(*this, p_preset, p_debug, p_path, p_flags, p_notify);
	String validation_error;
	if (!has_valid_project_configuration(p_preset, validation_error)) {
		add_message(EXPORT_MESSAGE_ERROR, TTR("Export"), validation_error);
		return ERR_INVALID_PARAMETER;
	}
	const String local_template = _find_template(p_preset, p_debug);
	if (local_template.is_empty()) {
		add_message(EXPORT_MESSAGE_ERROR, TTR("Export"), vformat(TTR("Local WeChat template not found for this build. Check the custom path or build \"%s\" beside the editor."), p_debug ? "wechat_debug.zip" : "wechat_release.zip"));
		return ERR_FILE_NOT_FOUND;
	}

	// Legacy .bin presets select the destination folder. The package entry point
	// always loads engine/empty-tips.bin, regardless of the chosen filename.
	const String path = p_path.is_relative_path() ? ProjectSettings::get_singleton()->globalize_path("res://").path_join(p_path) : ProjectSettings::get_singleton()->globalize_path(p_path);
	const String dir = (DirAccess::exists(path) ? path : path.get_base_dir()).simplify_path();
	if (p_path.is_empty() || FileAccess::exists(dir.path_join("project.godot"))) {
		add_message(EXPORT_MESSAGE_ERROR, TTR("Export"), TTR("Choose a separate folder for the Mini Game output."));
		return ERR_FILE_BAD_PATH;
	}
	const Error err = _export_game(p_preset, p_debug, dir, local_template);
	if (err != OK) {
		add_message(EXPORT_MESSAGE_ERROR, TTR("Export"), vformat(TTR("Failed to export the WeChat Mini Game to \"%s\" (%s)."), dir, error_names[err]));
	}
	return err;
}
