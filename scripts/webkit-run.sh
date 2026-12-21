#!/bin/sh
# U-safari: Playwright WebKit (headless WPE build) with the system libraries unpacked without root in
# ~/work/vendor/webkit-deps/root. Playwright's own wrapper resets LD_LIBRARY_PATH, so this replaces it.
# Used as executablePath by tests/browser/_browser.mjs when R0_BROWSER=webkit.
W="${R0_WEBKIT_DIR:-$HOME/.cache/ms-playwright/webkit-2413}/minibrowser-wpe"
R=${R0_WEBKIT_DEPS:-$HOME/work/vendor/webkit-deps/root}
export WEBKIT_EXEC_PATH="$W/bin" WEBKIT_INJECTED_BUNDLE_PATH="$W/lib" WEBKIT_INSPECTOR_RESOURCES_PATH="$W/share"
export LD_LIBRARY_PATH="$W/lib:$W/sys/lib:$R/usr/lib/x86_64-linux-gnu:$R/lib/x86_64-linux-gnu:$R/usr/lib/x86_64-linux-gnu/pulseaudio:$R/usr/lib/x86_64-linux-gnu/blas:$R/usr/lib/x86_64-linux-gnu/lapack"
export GST_PLUGIN_SYSTEM_PATH="$R/usr/lib/x86_64-linux-gnu/gstreamer-1.0" GIO_MODULE_DIR="$R/usr/lib/x86_64-linux-gnu/gio/modules"
export GSETTINGS_SCHEMA_DIR="$R/usr/share/glib-2.0/schemas" __EGL_VENDOR_LIBRARY_DIRS="$R/usr/share/glvnd/egl_vendor.d" LIBGL_DRIVERS_PATH=/usr/lib/x86_64-linux-gnu/dri
export XDG_DATA_DIRS="$R/usr/share:/usr/share" WEBKIT_FORCE_COMPLEX_TEXT=1 PLAYWRIGHT_SKIP_VALIDATE_HOST_REQUIREMENTS=1
exec "$W/bin/MiniBrowser" "$@"
