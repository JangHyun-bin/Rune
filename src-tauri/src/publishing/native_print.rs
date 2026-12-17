use super::{PageLayout, Paper};
use std::sync::Mutex;
use webkit2gtk::{PrintOperationExt, WebViewExt};

// Only the main webview prints. Consume the profile once so the next ordinary
// print request cannot inherit margins from an earlier book.
static NEXT: Mutex<Option<PageLayout>> = Mutex::new(None);

pub fn prepare(layout: PageLayout) -> Result<(), String> {
    *NEXT.lock().map_err(|error| error.to_string())? = Some(layout);
    Ok(())
}

pub fn connect(window: &tauri::WebviewWindow) -> tauri::Result<()> {
    window.with_webview(|webview| {
        webview.inner().connect_print(|_, operation| {
            let Some(layout) = NEXT.lock().ok().and_then(|mut next| next.take()) else {
                return false;
            };
            let paper = gtk::PaperSize::new(Some(match layout.page_size {
                Paper::A4 => "iso_a4",
                Paper::Letter => "na_letter",
            }));
            let page = gtk::PageSetup::new();
            page.set_paper_size(&paper);
            page.set_top_margin(layout.margins.top, gtk::Unit::Mm);
            page.set_bottom_margin(layout.margins.bottom, gtk::Unit::Mm);
            page.set_left_margin(layout.margins.left, gtk::Unit::Mm);
            page.set_right_margin(layout.margins.right, gtk::Unit::Mm);
            let settings = operation.print_settings().unwrap_or_default();
            settings.set_paper_size(&paper);
            operation.set_print_settings(&settings);
            operation.set_page_setup(&page);
            // Keep the native dialog so the user can change the printer or cancel.
            false
        });
    })
}
