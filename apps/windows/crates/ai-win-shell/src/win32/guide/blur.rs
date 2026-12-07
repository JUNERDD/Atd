use std::sync::Mutex;
use windows::{
    Foundation::{IPropertyValue, PropertyValue},
    Graphics::Effects::{
        IGraphicsEffect, IGraphicsEffect_Impl, IGraphicsEffectSource, IGraphicsEffectSource_Impl,
    },
    UI::Composition::{CompositionEffectBrush, CompositionEffectSourceParameter, Compositor},
    Win32::{
        Foundation::{E_FAIL, E_INVALIDARG},
        Graphics::Direct2D::CLSID_D2D1GaussianBlur,
        System::WinRT::Graphics::Direct2D::{
            GRAPHICS_EFFECT_PROPERTY_MAPPING, IGraphicsEffectD2D1Interop,
            IGraphicsEffectD2D1Interop_Impl,
        },
    },
    core::{Error, GUID, HSTRING, Interface, PCWSTR, Result, implement},
};

pub fn host_brush(compositor: &Compositor) -> Result<CompositionEffectBrush> {
    let backdrop = HSTRING::from("Backdrop");
    let source = CompositionEffectSourceParameter::Create(&backdrop)?;
    let blur: IGraphicsEffect = GaussianBlur {
        source: source.cast()?,
        name: Mutex::new(HSTRING::from("GuideBackdrop")),
    }
    .into();
    let brush = compositor.CreateEffectFactory(&blur)?.CreateBrush()?;
    brush.SetSourceParameter(&backdrop, &compositor.CreateHostBackdropBrush()?)?;
    Ok(brush)
}

#[implement(IGraphicsEffect, IGraphicsEffectSource, IGraphicsEffectD2D1Interop)]
struct GaussianBlur {
    source: IGraphicsEffectSource,
    name: Mutex<HSTRING>,
}

impl IGraphicsEffectSource_Impl for GaussianBlur_Impl {}

impl IGraphicsEffect_Impl for GaussianBlur_Impl {
    fn Name(&self) -> Result<HSTRING> {
        self.name
            .lock()
            .map(|name| name.clone())
            .map_err(|_| Error::from(E_FAIL))
    }

    fn SetName(&self, name: &HSTRING) -> Result<()> {
        *self.name.lock().map_err(|_| Error::from(E_FAIL))? = name.clone();
        Ok(())
    }
}

impl IGraphicsEffectD2D1Interop_Impl for GaussianBlur_Impl {
    fn GetEffectId(&self) -> Result<GUID> {
        Ok(CLSID_D2D1GaussianBlur)
    }

    fn GetNamedPropertyMapping(
        &self,
        _: &PCWSTR,
        _: *mut u32,
        _: *mut GRAPHICS_EFFECT_PROPERTY_MAPPING,
    ) -> Result<()> {
        // No named properties are requested when constructing this fixed blur.
        Err(Error::from(E_INVALIDARG))
    }

    fn GetPropertyCount(&self) -> Result<u32> {
        Ok(3)
    }

    fn GetProperty(&self, index: u32) -> Result<IPropertyValue> {
        let property = match index {
            0 => PropertyValue::CreateSingle(24.0)?,
            1 => PropertyValue::CreateUInt32(1)?, // D2D1_GAUSSIANBLUR_OPTIMIZATION_BALANCED
            2 => PropertyValue::CreateUInt32(1)?, // D2D1_BORDER_MODE_HARD
            _ => return Err(Error::from(E_INVALIDARG)),
        };
        property.cast()
    }

    fn GetSource(&self, index: u32) -> Result<IGraphicsEffectSource> {
        if index == 0 {
            Ok(self.source.clone())
        } else {
            Err(Error::from(E_INVALIDARG))
        }
    }

    fn GetSourceCount(&self) -> Result<u32> {
        Ok(1)
    }
}
