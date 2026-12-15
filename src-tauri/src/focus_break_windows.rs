use crate::{
    focus_break::{Phase, Plan},
    platform, Runtime,
};
use std::{thread, time::Duration};
use tauri::{
    AppHandle, Manager, Monitor, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder,
};

pub(crate) use crate::window_levels::focus_break_window_id as window_id;
use crate::window_levels::{overlay_is_topmost, FOCUS_BREAK_PREFIX};

pub fn clock_ms() -> u64 {
    (platform::monotonic_seconds() * 1_000.).round() as u64
}

pub fn close_windows(app: &AppHandle, id: u64) {
    app.state::<Runtime>()
        .focus_break_ready
        .lock()
        .unwrap()
        .retain(|label| window_id(label) != Some(id));
    for (label, w) in app.webview_windows() {
        if window_id(&label) == Some(id) {
            let _ = w.hide();
            let _ = w.destroy();
        }
    }
}

pub fn cancel(app: &AppHandle, id: u64) {
    let rt = app.state::<Runtime>();
    let cancelled = rt.engine.lock().unwrap().focus_break.finish(id, clock_ms());
    close_windows(app, id);
    if cancelled {
        crate::broadcast_tick(app);
    }
}

fn active_plan(app: &AppHandle, id: u64) -> bool {
    app.state::<Runtime>()
        .engine
        .lock()
        .unwrap()
        .focus_break
        .plan()
        .is_some_and(|p| p.id == id)
}

#[derive(Clone, Copy, PartialEq, Eq)]
struct Display {
    pos: PhysicalPosition<i32>,
    size: PhysicalSize<u32>,
}
impl Display {
    fn from_monitor(m: &Monitor) -> Self {
        Self {
            pos: *m.position(),
            size: *m.size(),
        }
    }
}

fn displays(app: &AppHandle) -> tauri::Result<Vec<Display>> {
    app.available_monitors().map(|monitors| {
        let mut values: Vec<_> = monitors.iter().map(Display::from_monitor).collect();
        values.sort_by_key(|d| (d.pos.x, d.pos.y, d.size.width, d.size.height));
        // Mirrored displays may report the same rectangle.
        values.dedup();
        values
    })
}

fn make_window(app: &AppHandle, id: u64, index: usize, d: Display) -> tauri::Result<WebviewWindow> {
    let label = format!("{FOCUS_BREAK_PREFIX}{id}-{index}");
    let w = WebviewWindowBuilder::new(
        app,
        &label,
        WebviewUrl::App("index.html?view=focus-break".into()),
    )
    .title("ADHD Coffee Time")
    .decorations(false)
    .transparent(true)
    .shadow(false)
    .resizable(false)
    .maximizable(false)
    .minimizable(false)
    .always_on_top(overlay_is_topmost(&label, false))
    .skip_taskbar(true)
    .focused(false)
    .focusable(true)
    .visible(false)
    .build()?;
    // Cover the physical monitor rectangle, including displays with negative
    // offsets or independent DPI. This is not exclusive fullscreen.
    w.set_position(d.pos)?;
    w.set_size(d.size)?;
    Ok(w)
}

pub(crate) fn request_focus(w: &WebviewWindow) {
    #[link(name = "user32")]
    extern "system" {
        fn SetForegroundWindow(window: isize) -> i32;
    }
    // Honor Windows' foreground restrictions. The pinned Tao set_focus()
    // implementation falls back to synthetic Alt input; do not use it here.
    if let Ok(hwnd) = w.hwnd() {
        unsafe { SetForegroundWindow(hwnd.0 as isize) };
    }
}

pub fn run(app: AppHandle, plan: Plan) {
    thread::spawn(move || {
        run_inner(&app, plan);
        cancel(&app, plan.id);
    });
}

fn run_inner(app: &AppHandle, plan: Plan) {
    let Ok(initial) = displays(app) else { return };
    if initial.is_empty() {
        return;
    }
    let primary = app
        .primary_monitor()
        .ok()
        .flatten()
        .as_ref()
        .map(Display::from_monitor);
    let mut windows = Vec::with_capacity(initial.len());
    for (i, d) in initial.iter().copied().enumerate() {
        if !active_plan(app, plan.id) {
            return;
        }
        let Ok(w) = make_window(app, plan.id, i, d) else {
            return;
        };
        windows.push(w);
    }

    let mut last = clock_ms();
    while active_plan(app, plan.id) && clock_ms() < plan.start_ms {
        let now = clock_ms();
        if now.saturating_sub(last) > 1_500 || platform::sample().1 {
            return;
        }
        last = now;
        thread::sleep(Duration::from_millis(
            plan.start_ms.saturating_sub(now).min(250),
        ));
    }
    let now = clock_ms();
    if !active_plan(app, plan.id)
        || plan.phase(now) != Phase::Active
        || now > plan.start_ms + 500
        || now.saturating_sub(last) > 1_500
        || platform::sample().1
        || displays(app).ok().as_ref() != Some(&initial)
    {
        return;
    }

    {
        let rt = app.state::<Runtime>();
        let ready = rt.focus_break_ready.lock().unwrap();
        // Fail open rather than covering any screen with an unresponsive panel.
        if !windows.iter().all(|w| ready.contains(w.label())) {
            return;
        }
    }
    // Serialize the final plan check with the on-screen operations, so an old
    // completion cannot become topmost after the user has cancelled it.
    let (shown, result) = std::sync::mpsc::sync_channel(1);
    let focus = primary
        .and_then(|p| initial.iter().position(|d| *d == p))
        .unwrap_or(0);
    let handle = app.clone();
    if app
        .run_on_main_thread(move || {
            let rt = handle.state::<Runtime>();
            let mut e = rt.engine.lock().unwrap();
            if !e.focus_break.plan().is_some_and(|p| p.id == plan.id)
                || plan.phase(clock_ms()) != Phase::Active
                || clock_ms() > plan.start_ms + 500
            {
                return;
            }
            if !windows.iter().all(|w| w.show().is_ok()) {
                return;
            }
            if !e.focus_break.mark_shown(plan.id, clock_ms()) {
                return;
            }
            request_focus(&windows[focus]);
            let _ = shown.send(());
        })
        .is_err()
        || result.recv_timeout(Duration::from_millis(600)).is_err()
    {
        return;
    }

    let mut last = clock_ms();
    let mut last_displays = last;
    while active_plan(app, plan.id) {
        let now = clock_ms();
        if plan.phase(now) != Phase::Active
            || now.saturating_sub(last) > 1_500
            || platform::sample().1
        {
            return;
        }
        if now.saturating_sub(last_displays) >= 1_000 {
            if displays(app).ok().as_ref() != Some(&initial) {
                return;
            }
            last_displays = now;
        }
        last = now;
        thread::sleep(Duration::from_millis(
            plan.end_ms.saturating_sub(now).min(250),
        ));
    }
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BreakSnapshot {
    language: String,
    theme: String,
    duration_ms: u64,
    remaining_ms: u64,
}

pub fn get_state(window: &WebviewWindow) -> Result<BreakSnapshot, String> {
    let id = window_id(window.label()).ok_or("errorUnknownAction")?;
    let rt = window.state::<Runtime>();
    let e = rt.engine.lock().unwrap();
    let plan = e
        .focus_break
        .plan()
        .filter(|p| p.id == id)
        .ok_or("errorUnknownAction")?;
    Ok(BreakSnapshot {
        language: e.settings.language.clone(),
        theme: e.settings.theme.clone(),
        duration_ms: plan.end_ms - plan.start_ms,
        remaining_ms: plan.end_ms.saturating_sub(clock_ms()),
    })
}

pub fn ready(window: &WebviewWindow) -> Result<(), String> {
    let id = window_id(window.label()).ok_or("errorUnknownAction")?;
    let rt = window.state::<Runtime>();
    let e = rt.engine.lock().unwrap();
    if !e.focus_break.plan().is_some_and(|p| p.id == id) {
        return Err("errorUnknownAction".into());
    }
    rt.focus_break_ready
        .lock()
        .unwrap()
        .insert(window.label().to_owned());
    Ok(())
}
