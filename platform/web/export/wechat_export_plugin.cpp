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

	Error open(const String &p_path, bool p_debug, bool &r_glx) {
		zlib_filefunc64_def io = zipio_create_io(&file);
		zip = unzOpen2_64(p_path.utf8().get_data(), &io);
		if (!zip) {
			return ERR_FILE_CANT_OPEN;
		}
		Vector<uint8_t> data;
		RETURN_IF_ERROR(read("wechat.version", data, 128));
		const String version = String::utf8((const char *)data.ptr(), data.size());
		const String prefix = String("1:" GODOT_VERSION_BRANCH ":") + (p_debug ? "template_debug:" : "template_release:");
		if (version != prefix + "0" && version != prefix + "1") {
			return ERR_FILE_UNRECOGNIZED;
		}
		r_glx = version.ends_with("1");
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

Error EditorExportPlatformWeChat::_export_game(const Ref<EditorExportPreset> &p_preset, bool p_debug, const String &p_dir, const String &p_template) {
	WeChatTemplate package;
	bool glx = false;
	Error err = package.open(p_template, p_debug, glx);
	if (err != OK) {
		add_message(EXPORT_MESSAGE_ERROR, TTR("Export"), vformat(TTR("Invalid or incompatible WeChat template: \"%s\"."), p_template));
		return err;
	}

	// Stage the engine and pack before touching an existing Mini Game project.
	Ref<DirAccess> staging = DirAccess::create_temp("godot_wechat", false, &err);
	RETURN_IF_ERROR(err);
	const String dir = staging->get_current_dir();
	RETURN_IF_ERROR(staging->make_dir("engine"));
	Vector<String> files;
	// Use fixed output paths even for a user-supplied archive.
	for (const char *name : { "game.js", "weapp-adapter.js", "godot-loader.js", "godot-sdk.js", "engine/game.js", "engine/godot.js", "engine/godot.wasm.br", "godot-runtime-license.txt" }) {
		Vector<uint8_t> data;
		RETURN_IF_ERROR(package.read(name, data));
		Ref<FileAccess> file = FileAccess::open(dir.path_join(name), FileAccess::WRITE, &err);
		RETURN_IF_ERROR(err);
		ERR_FAIL_COND_V(!file->store_buffer(data), ERR_FILE_CANT_WRITE);
		files.push_back(name);
	}

	Dictionary project;
	RETURN_IF_ERROR(read_config(p_dir.path_join("project.config.json"), project));
	project["compileType"] = "game";
	project["appid"] = String(p_preset->get(String(APP_ID))).strip_edges();
	project["projectname"] = String(p_preset->get(String(PROJECT_NAME))).strip_edges();
	if (!project.has("setting")) {
		Dictionary settings;
		settings["es6"] = true;
		settings["minified"] = true;
		project["setting"] = settings;
	}
	RETURN_IF_ERROR(write_config(dir.path_join("project.config.json"), project));
	files.push_back("project.config.json");

	Dictionary game;
	RETURN_IF_ERROR(read_config(p_dir.path_join("game.json"), game));
	game["deviceOrientation"] = p_preset->get(String(ORIENTATION));
	for (const char *key : { "iOSHighPerformance", "iOSHighPerformance+" }) {
		if (!game.has(key)) {
			game[key] = true;
		}
	}
	RETURN_IF_ERROR(merge_engine_package(game));
	RETURN_IF_ERROR(write_config(dir.path_join("game.json"), game));
	files.push_back("game.json");

	Dictionary config;
	config["glx"] = glx;
	config["audioSeconds"] = MAX(0.0, double(p_preset->get(String(AUDIO_SECONDS))));
	config["audioBytes"] = CLAMP(int64_t(p_preset->get(String(AUDIO_MIB))), int64_t(1), int64_t(2048)) * 1024 * 1024;
	for (const String &key : { String(BACKGROUND), String(LOGO) }) {
		const String source = p_preset->get(key);
		const String label = key == BACKGROUND ? "background" : "logo";
		String dest;
		if (!source.is_empty()) {
			RETURN_IF_ERROR(staging->make_dir_recursive("images"));
			dest = "images/" + label + "." + source.get_extension().to_lower();
			RETURN_IF_ERROR(DirAccess::copy_absolute(source, dir.path_join(dest)));
			files.push_back(dest);
		}
		config[label] = dest;
	}
	RETURN_IF_ERROR(write_config(dir.path_join("game-config.js"), config, true));
	files.push_back("game-config.js");

	const String pack = "engine/demo-pck.bin";
	RETURN_IF_ERROR(save_pack(p_preset, p_debug, dir.path_join(pack)));
	files.push_back(pack);

	RETURN_IF_ERROR(DirAccess::make_dir_recursive_absolute(p_dir));
	Ref<DirAccess> output = DirAccess::open(p_dir, &err);
	RETURN_IF_ERROR(err);
	for (const String &path : files) {
		const String parent = path.get_base_dir();
		ERR_FAIL_COND_V(output->is_link(path) || (!parent.is_empty() && output->is_link(parent)), ERR_FILE_BAD_PATH);
	}
	for (const String &path : files) {
		if (!path.get_base_dir().is_empty()) {
			RETURN_IF_ERROR(output->make_dir_recursive(path.get_base_dir()));
		}
		RETURN_IF_ERROR(DirAccess::copy_absolute(dir.path_join(path), p_dir.path_join(path)));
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
	// always loads engine/demo-pck.bin, regardless of the chosen filename.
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
