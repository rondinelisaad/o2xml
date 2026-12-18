use tauri::{App, LogicalSize, Manager, PhysicalPosition, PhysicalRect, WebviewWindow};

const WORK_AREA_INSET: f64 = 8.0;

struct Placement {
    position: PhysicalPosition<i32>,
    size: LogicalSize<f64>,
}

fn fit_window(
    area: PhysicalRect<i32, u32>,
    scale: f64,
    preferred: LogicalSize<f64>,
    frame: LogicalSize<f64>,
) -> Option<Placement> {
    if area.size.width == 0 || area.size.height == 0 || !scale.is_finite() || scale <= 0.0 {
        return None;
    }

    let fit_axis = |start: i32, extent: u32, preferred: f64, frame: f64| {
        let available = f64::from(extent) / scale - frame;
        let inset = WORK_AREA_INSET.min((available - 1.0).max(0.0) / 2.0);
        let size = preferred.min(available - 2.0 * inset).floor().max(1.0);
        let offset = ((f64::from(extent) - (size + frame) * scale) / 2.0).floor();
        (start.saturating_add(offset.max(0.0) as i32), size)
    };
    let (x, width) = fit_axis(
        area.position.x,
        area.size.width,
        preferred.width,
        frame.width,
    );
    let (y, height) = fit_axis(
        area.position.y,
        area.size.height,
        preferred.height,
        frame.height,
    );
    Some(Placement {
        position: PhysicalPosition::new(x, y),
        size: LogicalSize::new(width, height),
    })
}

fn place_window(
    window: &WebviewWindow,
    config: &tauri::utils::config::WindowConfig,
) -> tauri::Result<()> {
    let pointer = window.cursor_position().ok();
    let monitor = pointer
        .and_then(|point| {
            // Tao's macOS monitor lookup uses desktop points, while its cursor
            // getter scales those points by the primary display's scale factor.
            #[cfg(target_os = "macos")]
            let point =
                point.to_logical::<f64>(window.primary_monitor().ok().flatten()?.scale_factor());
            window.monitor_from_point(point.x, point.y).ok().flatten()
        })
        .or_else(|| window.current_monitor().ok().flatten())
        .or_else(|| window.primary_monitor().ok().flatten());
    let Some(monitor) = monitor else {
        return Ok(());
    };

    let mut area = *monitor.work_area();
    if area.size.width == 0 || area.size.height == 0 {
        area.position = *monitor.position();
        area.size = *monitor.size();
    }
    let outer = window.outer_size()?;
    let inner = window.inner_size()?;
    let current_scale = window.scale_factor()?;
    let frame = LogicalSize::new(
        f64::from(outer.width.saturating_sub(inner.width)) / current_scale,
        f64::from(outer.height.saturating_sub(inner.height)) / current_scale,
    );
    let preferred = LogicalSize::new(config.width, config.height);
    let Some(placement) = fit_window(area, monitor.scale_factor(), preferred, frame) else {
        return Ok(());
    };

    let min_width = config.min_width.unwrap_or_default();
    let min_height = config.min_height.unwrap_or_default();
    if placement.size.width < min_width || placement.size.height < min_height {
        window.set_min_size(Some(LogicalSize::new(
            min_width.min(placement.size.width),
            min_height.min(placement.size.height),
        )))?;
    }
    window.set_size(placement.size)?;
    // AppKit's global positioning uses points even across mixed-scale displays.
    #[cfg(target_os = "macos")]
    let position = placement.position.to_logical::<f64>(monitor.scale_factor());
    #[cfg(not(target_os = "macos"))]
    let position = placement.position;
    window.set_position(position)?;
    #[cfg(target_os = "windows")]
    if (current_scale - monitor.scale_factor()).abs() > f64::EPSILON {
        // Moving between displays can make Windows apply its own DPI resize.
        // Reapply the planned rectangle in the destination's physical pixels.
        let size = placement.size.to_physical::<u32>(monitor.scale_factor());
        window.set_size(size)?;
        window.set_position(position)?;
    }
    Ok(())
}

pub fn show_main_window(app: &mut App) -> Result<(), Box<dyn std::error::Error>> {
    let Some(config) = app
        .config()
        .app
        .windows
        .iter()
        .find(|window| window.label == "main")
    else {
        return Ok(());
    };
    let Some(window) = app.get_webview_window(&config.label) else {
        return Ok(());
    };
    show_configured_window(&window, config)?;
    Ok(())
}

fn show_configured_window(
    window: &WebviewWindow,
    config: &tauri::utils::config::WindowConfig,
) -> tauri::Result<()> {
    if let Err(error) = place_window(window, config) {
        tracing::warn!(%error, "could not fit the initial window to the monitor");
    }
    window.show()?;
    if config.focus {
        let _ = window.set_focus();
    }
    Ok(())
}

#[cfg(windows)]
pub fn reopen_main_window(app: &tauri::AppHandle) -> tauri::Result<()> {
    let Some(config) = app
        .config()
        .app
        .windows
        .iter()
        .find(|window| window.label == "main")
    else {
        return Ok(());
    };
    let window = tauri::WebviewWindowBuilder::from_config(app, config)?.build()?;
    show_configured_window(&window, config)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tauri::PhysicalSize;

    const PREFERRED: LogicalSize<f64> = LogicalSize::new(1440.0, 900.0);
    const FRAME: LogicalSize<f64> = LogicalSize::new(16.0, 39.0);

    #[test]
    fn fits_in_the_left_monitor_with_a_smaller_scaled_work_area() -> Result<(), &'static str> {
        let scale = 1.25;
        let area = PhysicalRect {
            position: PhysicalPosition::new(-1600, -170),
            size: PhysicalSize::new(1600, 860),
        };
        let placement = fit_window(area, scale, PREFERRED, FRAME)
            .ok_or("the external monitor should have a usable work area")?;
        assert_eq!(placement.size, LogicalSize::new(1248.0, 633.0));
        assert!(placement.position.x >= area.position.x);
        assert!(placement.position.y >= area.position.y);
        assert!(
            f64::from(placement.position.x) + (placement.size.width + FRAME.width) * scale <= 0.0
        );
        assert!(
            f64::from(placement.position.y) + (placement.size.height + FRAME.height) * scale
                <= 690.0
        );
        Ok(())
    }

    #[test]
    fn centers_the_preferred_size_on_a_monitor_to_the_right() -> Result<(), &'static str> {
        let area = PhysicalRect {
            position: PhysicalPosition::new(1920, 40),
            size: PhysicalSize::new(1920, 1000),
        };
        let placement = fit_window(area, 1.0, PREFERRED, FRAME)
            .ok_or("the external monitor should have a usable work area")?;
        assert_eq!(placement.size, PREFERRED);
        assert_eq!(placement.position, PhysicalPosition::new(2152, 70));
        Ok(())
    }

    #[test]
    fn shrinks_below_the_default_minimum_height_on_a_short_display() -> Result<(), &'static str> {
        let area = PhysicalRect {
            position: PhysicalPosition::new(0, 0),
            size: PhysicalSize::new(1280, 720),
        };
        let placement = fit_window(area, 1.5, PREFERRED, FRAME)
            .ok_or("the notebook display should have a usable work area")?;
        assert_eq!(placement.size.height, 425.0);
        Ok(())
    }
}
