use serde::Deserialize;
use std::time::Duration;

#[derive(Clone, Copy, Debug, Deserialize)]
pub struct GuidePost {
    pub rect: Option<PageRect>,
    pub radius: f64,
    pub fade: f64,
}

#[derive(Clone, Copy, Debug, Deserialize)]
pub struct PageRect {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct NativeRect {
    pub x: f32,
    pub y: f32,
    pub width: f32,
    pub height: f32,
    pub radius: f32,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Change {
    Move(NativeRect),
    Show(NativeRect, Duration),
    Hide(Duration),
}

#[derive(Clone, Copy, Debug, Default)]
pub struct GuideSurface {
    rect: Option<(PageRect, f64)>,
    shown: bool,
}

impl GuideSurface {
    pub fn update(&mut self, post: GuidePost, scale: f64, bounds: (i32, i32)) -> Option<Change> {
        let fade = Duration::try_from_secs_f64(post.fade).ok()?;
        if let Some(rect) = post.rect {
            let geometry = clip(rect, post.radius, scale, bounds)?;
            self.rect = Some((rect, post.radius));
            let already_shown = std::mem::replace(&mut self.shown, true);
            Some(if already_shown {
                Change::Move(geometry)
            } else {
                Change::Show(geometry, fade)
            })
        } else if std::mem::replace(&mut self.shown, false) {
            Some(Change::Hide(fade))
        } else {
            None
        }
    }

    pub fn resized(self, scale: f64, bounds: (i32, i32)) -> Option<NativeRect> {
        let (rect, radius) = self.rect?;
        clip(rect, radius, scale, bounds)
    }
}

fn clip(rect: PageRect, radius: f64, scale: f64, bounds: (i32, i32)) -> Option<NativeRect> {
    if ![rect.x, rect.y, rect.width, rect.height, radius, scale]
        .into_iter()
        .all(f64::is_finite)
        || rect.x < 0.0
        || rect.y < 0.0
        || rect.width <= 0.0
        || rect.height <= 0.0
        || radius < 0.0
        || scale <= 0.0
        || bounds.0 <= 0
        || bounds.1 <= 0
    {
        return None;
    }
    let left = (rect.x * scale).min(f64::from(bounds.0));
    let top = (rect.y * scale).min(f64::from(bounds.1));
    let right = ((rect.x + rect.width) * scale).min(f64::from(bounds.0));
    let bottom = ((rect.y + rect.height) * scale).min(f64::from(bounds.1));
    let (width, height) = (right - left, bottom - top);
    (width > 0.0 && height > 0.0).then_some(NativeRect {
        x: left as f32,
        y: top as f32,
        width: width as f32,
        height: height as f32,
        radius: (radius * scale).min(width.min(height) / 2.0) as f32,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const BOUNDS: (i32, i32) = (1000, 600);
    const PAGE: GuidePost = GuidePost {
        rect: Some(PageRect {
            x: 80.0,
            y: 100.0,
            width: 600.0,
            height: 500.0,
        }),
        radius: 300.0,
        fade: 0.42,
    };
    const HIDE: GuidePost = GuidePost {
        rect: None,
        radius: 0.0,
        fade: 0.15,
    };

    #[test]
    fn clips_and_scales_guide_material_to_physical_client_extent() {
        let mut surface = GuideSurface::default();
        let expected = NativeRect {
            x: 120.0,
            y: 150.0,
            width: 880.0,
            height: 450.0,
            radius: 225.0,
        };
        assert_eq!(
            surface.update(PAGE, 1.5, BOUNDS),
            Some(Change::Show(expected, Duration::from_millis(420)))
        );
        assert_eq!(
            surface.resized(1.0, (200, 250)),
            Some(NativeRect {
                x: 80.0,
                y: 100.0,
                width: 120.0,
                height: 150.0,
                radius: 60.0,
            })
        );
    }

    #[test]
    fn moves_without_restarting_fade_and_preserves_geometry_while_fading_out() {
        let mut surface = GuideSurface::default();
        assert!(matches!(
            surface.update(PAGE, 1.0, BOUNDS),
            Some(Change::Show(..))
        ));
        assert!(matches!(
            surface.update(PAGE, 1.0, BOUNDS),
            Some(Change::Move(..))
        ));
        assert_eq!(
            surface.update(HIDE, 1.0, BOUNDS),
            Some(Change::Hide(Duration::from_millis(150)))
        );
        assert!(surface.resized(1.0, BOUNDS).is_some());
        assert_eq!(surface.update(HIDE, 1.0, BOUNDS), None);
        assert!(matches!(
            surface.update(PAGE, 1.0, BOUNDS),
            Some(Change::Show(..))
        ));
    }

    #[test]
    fn ignores_empty_or_invalid_posts_and_discards_old_geometry_on_document_reset() {
        let mut surface = GuideSurface::default();
        assert_eq!(surface.update(PAGE, 1.0, (50, 50)), None);
        let invalid = GuidePost {
            radius: f64::INFINITY,
            ..PAGE
        };
        assert_eq!(surface.update(invalid, 1.0, BOUNDS), None);
        let invalid_time = GuidePost {
            fade: f64::NAN,
            ..PAGE
        };
        assert_eq!(surface.update(invalid_time, 1.0, BOUNDS), None);
        assert!(matches!(
            surface.update(PAGE, 1.0, BOUNDS),
            Some(Change::Show(..))
        ));
        surface = GuideSurface::default();
        assert_eq!(surface.resized(1.0, BOUNDS), None);
        assert_eq!(surface.update(HIDE, 1.0, BOUNDS), None);
        assert!(matches!(
            surface.update(PAGE, 1.0, BOUNDS),
            Some(Change::Show(..))
        ));
    }
}
