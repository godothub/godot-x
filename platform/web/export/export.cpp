/**************************************************************************/
/*  export.cpp                                                            */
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

#include "export.h"

#include "export_plugin.h"
#include "wechat_export_plugin.h"

#include "core/object/class_db.h"
#include "editor/export/editor_export.h"
#include "editor/export/editor_export_plugin.h"
#include "editor/settings/editor_settings.h"

// These editor resources use the original add-on's GDExtension classes.
// Read their profile as data and skip them before text-to-binary conversion.
class WeChatProfileFilter : public EditorExportPlugin {
public:
	String get_name() const override { return "WeChatProfileFilter"; }

	void _export_file(const String &p_path, const String &p_type, const HashSet<String> &p_features) override {
		if (!Object::cast_to<EditorExportPlatformWeChat>(get_export_platform().ptr())) {
			return;
		}
		if (p_path == "res://subpacks/subpack_profile.tres" || p_path.begins_with("res://addons/godot_subpack/") ||
				(p_path == "res://subpacks/subpack_manifest.json" && bool(get_export_preset()->get("subpack/enabled")))) {
			skip();
		}
	}
};

void register_web_exporter_types() {
	GDREGISTER_VIRTUAL_CLASS(EditorExportPlatformWeb);
	GDREGISTER_VIRTUAL_CLASS(EditorExportPlatformWeChat);
}

void register_web_exporter() {
	// TODO: Move to editor_settings.cpp
	EDITOR_DEF("export/web/http_host", "localhost");
	EDITOR_DEF("export/web/http_port", 8060);
	EDITOR_DEF("export/web/use_tls", false);
	EDITOR_DEF("export/web/tls_key", "");
	EDITOR_DEF("export/web/tls_certificate", "");
	EditorSettings::get_singleton()->add_property_hint(PropertyInfo(Variant::INT, "export/web/http_port", PROPERTY_HINT_RANGE, "1,65535,1"));
	EditorSettings::get_singleton()->add_property_hint(PropertyInfo(Variant::STRING, "export/web/tls_key", PROPERTY_HINT_GLOBAL_FILE, "*.key"));
	EditorSettings::get_singleton()->add_property_hint(PropertyInfo(Variant::STRING, "export/web/tls_certificate", PROPERTY_HINT_GLOBAL_FILE, "*.crt,*.pem"));

	Ref<EditorExportPlatformWeb> platform;
	platform.instantiate();
	EditorExport::get_singleton()->add_export_platform(platform);

	Ref<EditorExportPlatformWeChat> wechat;
	wechat.instantiate();
	EditorExport::get_singleton()->add_export_platform(wechat);
	Ref<WeChatProfileFilter> filter;
	filter.instantiate();
	EditorExport::get_singleton()->add_export_plugin(filter);
}
