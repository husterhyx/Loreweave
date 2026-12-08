fn main() {
    tauri_build::build();
    // Library integration tests exercise the HTTP handler, which also links
    // Tauri's Windows event code. They need Common Controls v6 like the app.
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") {
        println!("cargo:rustc-link-arg=/MANIFEST:EMBED");
        println!("cargo:rustc-link-arg=/MANIFESTDEPENDENCY:type='win32' name='Microsoft.Windows.Common-Controls' version='6.0.0.0' processorArchitecture='*' publicKeyToken='6595b64144ccf1df' language='*'");
        // The application binary already embeds Tauri's full manifest through
        // resource.lib; do not generate a second manifest resource for it.
        println!("cargo:rustc-link-arg-bins=/MANIFEST:NO");
    }
}
