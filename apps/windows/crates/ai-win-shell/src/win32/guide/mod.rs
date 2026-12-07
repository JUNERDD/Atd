mod blur;
mod dispatcher;

use super::{
    appearance::SystemAppearance,
    backdrop,
    guide_surface::{Change, GuidePost, GuideSurface, NativeRect},
};
use std::{cell::Cell, time::Duration};
use windows::{
    Foundation::TimeSpan,
    UI::{
        Color,
        Composition::{
            AnimationStopBehavior, CompositionBrush, CompositionRoundedRectangleGeometry,
            Compositor, ContainerVisual, Desktop::DesktopWindowTarget, SpriteVisual,
        },
    },
    Win32::{
        Foundation::HWND,
        Graphics::Gdi::{COLOR_WINDOW, GetSysColor},
        System::WinRT::Composition::ICompositorDesktopInterop,
    },
    core::{HSTRING, IUnknown, Interface, Result},
};
use windows_numerics::{Vector2, Vector3};

pub use dispatcher::shutdown;

#[derive(Debug)]
pub struct GuideComposition {
    hwnd: HWND,
    compositor: Compositor,
    target: DesktopWindowTarget,
    material: ContainerVisual,
    rounded: CompositionRoundedRectangleGeometry,
    blur: SpriteVisual,
    tint: SpriteVisual,
    surface: Cell<GuideSurface>,
}

impl GuideComposition {
    pub fn attach(hwnd: HWND) -> Result<(Self, IUnknown)> {
        dispatcher::ensure()?;
        let compositor = Compositor::new()?;
        let interop = compositor.cast::<ICompositorDesktopInterop>()?;
        // SAFETY: This guide HWND is alive on the creating STA and owns the DesktopWindowTarget.
        let target = unsafe { interop.CreateDesktopWindowTarget(hwnd, false)? };
        let root = compositor.CreateContainerVisual()?;
        root.SetRelativeSizeAdjustment(Vector2 { X: 1.0, Y: 1.0 })?;
        let web = compositor.CreateContainerVisual()?;
        web.SetRelativeSizeAdjustment(Vector2 { X: 1.0, Y: 1.0 })?;
        let material = compositor.CreateContainerVisual()?;
        material.SetOpacity(0.0)?;
        let rounded = compositor.CreateRoundedRectangleGeometry()?;
        let clip = compositor.CreateGeometricClipWithGeometry(&rounded)?;
        material.SetClip(&clip)?;
        let blur = compositor.CreateSpriteVisual()?;
        let tint = compositor.CreateSpriteVisual()?;
        for visual in [&blur, &tint] {
            visual.SetRelativeSizeAdjustment(Vector2 { X: 1.0, Y: 1.0 })?;
            material.Children()?.InsertAtTop(visual)?;
        }
        root.Children()?.InsertAtBottom(&material)?;
        root.Children()?.InsertAtTop(&web)?;
        target.SetRoot(&root)?;
        Ok((
            Self {
                hwnd,
                compositor,
                target,
                material,
                rounded,
                blur,
                tint,
                surface: Cell::default(),
            },
            web.cast()?,
        ))
    }

    pub fn appearance(&self, system: &SystemAppearance) -> Result<()> {
        let transparent =
            !system.reduce_transparency && backdrop::enable_host_backdrop(self.hwnd, true);
        // Capability decisions follow the real option/brush results. Older runtimes and reduced
        // transparency keep the same native visual, with a solid fill and the same clipping.
        let glass = transparent
            && blur::host_brush(&self.compositor)
                .and_then(|brush| self.blur.SetBrush(&brush))
                .is_ok();
        if !glass {
            let _ = self.blur.SetBrush(None::<&CompositionBrush>);
            backdrop::enable_host_backdrop(self.hwnd, false);
        }
        let color = if system.high_contrast {
            // SAFETY: COLOR_WINDOW is a valid system color index.
            let color = unsafe { GetSysColor(COLOR_WINDOW) };
            Color {
                A: 255,
                R: color as u8,
                G: (color >> 8) as u8,
                B: (color >> 16) as u8,
            }
        } else {
            Color {
                A: if glass { 166 } else { 255 },
                R: 32,
                G: 32,
                B: 32,
            }
        };
        self.tint
            .SetBrush(&self.compositor.CreateColorBrushWithColor(color)?)?;
        Ok(())
    }

    pub fn update(&self, post: GuidePost, scale: f64, bounds: (i32, i32)) -> Result<()> {
        let mut next = self.surface.get();
        match next.update(post, scale, bounds) {
            Some(Change::Move(rect)) => self.place(rect)?,
            Some(Change::Show(rect, fade)) => {
                self.place(rect)?;
                self.fade(1.0, fade)?;
            }
            Some(Change::Hide(fade)) => self.fade(0.0, fade)?,
            None => return Ok(()),
        }
        self.surface.set(next);
        Ok(())
    }

    pub fn resize(&self, scale: f64, bounds: (i32, i32)) -> Result<()> {
        if let Some(rect) = self.surface.get().resized(scale, bounds) {
            self.place(rect)
        } else {
            self.material.SetIsVisible(false)
        }
    }

    pub fn reset(&self) -> Result<()> {
        self.surface.set(GuideSurface::default());
        self.material.SetIsVisible(false)?;
        self.fade(0.0, Duration::ZERO)
    }

    fn place(&self, rect: NativeRect) -> Result<()> {
        let size = Vector2 {
            X: rect.width,
            Y: rect.height,
        };
        self.material.SetOffset(Vector3 {
            X: rect.x,
            Y: rect.y,
            Z: 0.0,
        })?;
        self.rounded.SetSize(size)?;
        self.rounded.SetCornerRadius(Vector2 {
            X: rect.radius,
            Y: rect.radius,
        })?;
        self.material.SetSize(size)?;
        self.material.SetIsVisible(true)
    }

    fn fade(&self, to: f32, duration: Duration) -> Result<()> {
        let opacity = HSTRING::from("Opacity");
        let ticks = i64::try_from(duration.as_nanos() / 100);
        let animated = (|| {
            let ticks = ticks.ok().filter(|ticks| *ticks >= 10_000)?;
            let animation = self.compositor.CreateScalarKeyFrameAnimation().ok()?;
            animation.SetDuration(TimeSpan { Duration: ticks }).ok()?;
            animation
                .SetStopBehavior(AnimationStopBehavior::SetToFinalValue)
                .ok()?;
            animation
                .InsertExpressionKeyFrame(0.0, &HSTRING::from("this.StartingValue"))
                .ok()?;
            let ease = self
                .compositor
                .CreateCubicBezierEasingFunction(
                    Vector2 { X: 0.42, Y: 0.0 },
                    Vector2 { X: 0.58, Y: 1.0 },
                )
                .ok()?;
            animation
                .InsertKeyFrameWithEasingFunction(1.0, to, &ease)
                .ok()?;
            self.material.StartAnimation(&opacity, &animation).ok()
        })()
        .is_some();
        if !animated {
            self.material.StopAnimation(&opacity)?;
            self.material.SetOpacity(to)?;
        }
        Ok(())
    }
}

impl Drop for GuideComposition {
    fn drop(&mut self) {
        let _ = self.reset();
        let _ = self
            .target
            .SetRoot(None::<&windows::UI::Composition::Visual>);
    }
}
