use crate::win32::dpi_geometry::{Rect, constrain, pixels};

pub(super) fn position(work: Rect, dpi: u32, countdown: bool) -> Rect {
    let (width, height, inset) = if countdown {
        (360.0, 142.0, 8.0)
    } else {
        (272.0, 48.0, 158.0)
    };
    let (width, height) = (pixels(width, dpi), pixels(height, dpi));
    constrain(
        work,
        Rect {
            x: work.x + (work.width - width) / 2,
            y: work.y + pixels(inset, dpi),
            width,
            height,
        },
    )
}

pub(super) fn buttons(client: Rect, dpi: u32) -> [Rect; 2] {
    let (margin, gap, height, bottom) = (
        pixels(12.0, dpi),
        pixels(8.0, dpi),
        pixels(32.0, dpi),
        pixels(9.0, dpi),
    );
    let width = (client.width - 2 * margin - gap).max(0) / 2;
    let y = (client.height - height - bottom).max(0);
    [
        Rect {
            x: margin,
            y,
            width,
            height,
        },
        Rect {
            x: margin + width + gap,
            y,
            width,
            height,
        },
    ]
}

pub(super) fn button_at(client: Rect, dpi: u32, point: (i32, i32)) -> Option<usize> {
    buttons(client, dpi).iter().position(|button| {
        (button.x..button.x + button.width).contains(&point.0)
            && (button.y..button.y + button.height).contains(&point.1)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn button_hit_boxes_are_physical_and_dont_include_the_gap() {
        let client = Rect {
            x: 0,
            y: 0,
            width: 540,
            height: 213,
        };
        let [back, cancel] = buttons(client, 144);
        assert_eq!(button_at(client, 144, (back.x, back.y)), Some(0));
        assert_eq!(button_at(client, 144, (cancel.x, cancel.y)), Some(1));
        assert_eq!(button_at(client, 144, (back.x + back.width, back.y)), None);
        assert_eq!(
            button_at(client, 144, (cancel.x, cancel.y + cancel.height)),
            None
        );
    }

    #[test]
    fn high_dpi_overlay_stays_on_a_negative_origin_monitor() {
        let monitor = Rect {
            x: -1920,
            y: -300,
            width: 1920,
            height: 980,
        };
        let countdown = position(monitor, 144, true);
        let key = position(monitor, 144, false);
        assert_eq!(countdown.width, 540);
        assert_eq!(countdown.y, -288);
        assert_eq!(key.y, -63);
        assert!(countdown.x < 0 && key.x < 0);
    }
}
