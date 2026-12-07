#[cfg(windows)]
use windows::{
    Graphics::DirectX::Direct3D11::{IDirect3DDevice, IDirect3DSurface},
    Win32::{
        Foundation::{E_FAIL, E_INVALIDARG, HMODULE},
        Graphics::{
            Direct3D::D3D_DRIVER_TYPE_HARDWARE,
            Direct3D11::*,
            Dxgi::{Common::DXGI_FORMAT_B8G8R8A8_UNORM, IDXGIDevice},
        },
        System::WinRT::Direct3D11::{
            CreateDirect3D11DeviceFromDXGIDevice, IDirect3DDxgiInterfaceAccess,
        },
    },
    core::{Error, Interface, Result},
};

#[cfg(windows)]
pub(crate) struct Device {
    pub winrt: IDirect3DDevice,
    device: ID3D11Device,
    context: ID3D11DeviceContext,
}

#[cfg(all(test, not(windows)))]
pub(crate) struct Device;

pub(crate) struct Pixels {
    pub width: u32,
    pub height: u32,
    pub bgra: Vec<u8>,
}

#[cfg(windows)]
impl Device {
    pub fn new() -> Result<Self> {
        let (mut device, mut context) = (None, None);
        // SAFETY: System D3D11 supplies owned interfaces in the two output slots.
        unsafe {
            D3D11CreateDevice(
                None,
                D3D_DRIVER_TYPE_HARDWARE,
                HMODULE::default(),
                D3D11_CREATE_DEVICE_BGRA_SUPPORT,
                None,
                D3D11_SDK_VERSION,
                Some(&mut device),
                None,
                Some(&mut context),
            )?;
        }
        let device = device.ok_or_else(|| Error::from(E_FAIL))?;
        let dxgi: IDXGIDevice = device.cast()?;
        // SAFETY: dxgi and the projected WinRT interface refer to the same live D3D device.
        let winrt = unsafe { CreateDirect3D11DeviceFromDXGIDevice(&dxgi)? }.cast()?;
        Ok(Self {
            winrt,
            device,
            context: context.ok_or_else(|| Error::from(E_FAIL))?,
        })
    }

    pub fn read(&self, source: &IDirect3DSurface, width: u32, height: u32) -> Result<Pixels> {
        if width == 0 || height == 0 || u64::from(width) * u64::from(height) > 32_000_000 {
            return Err(Error::from(E_INVALIDARG));
        }
        let access: IDirect3DDxgiInterfaceAccess = source.cast()?;
        // SAFETY: Map succeeds only for the staging texture on this context. The checked
        // rectangle stays inside its storage; copy only visible pixels, never padding.
        unsafe {
            let texture: ID3D11Texture2D = access.GetInterface()?;
            let mut desc = D3D11_TEXTURE2D_DESC::default();
            texture.GetDesc(&mut desc);
            if desc.Format != DXGI_FORMAT_B8G8R8A8_UNORM
                || desc.Width != width
                || desc.Height != height
            {
                return Err(Error::from(E_INVALIDARG));
            }
            desc.Usage = D3D11_USAGE_STAGING;
            desc.CPUAccessFlags = D3D11_CPU_ACCESS_READ.0 as u32;
            desc.BindFlags = 0;
            desc.MiscFlags = 0;
            let mut staging = None;
            self.device
                .CreateTexture2D(&desc, None, Some(&mut staging))?;
            let staging = staging.ok_or_else(|| Error::from(E_FAIL))?;
            self.context.CopyResource(&staging, &texture);
            let mut mapped = D3D11_MAPPED_SUBRESOURCE::default();
            self.context
                .Map(&staging, 0, D3D11_MAP_READ, 0, Some(&mut mapped))?;
            let stride = width as usize * 4;
            let result = if mapped.pData.is_null() || (mapped.RowPitch as usize) < stride {
                Err(Error::from(E_FAIL))
            } else {
                let mut bgra = Vec::with_capacity(stride * height as usize);
                for row in 0..height as usize {
                    let start = mapped
                        .pData
                        .cast::<u8>()
                        .add(row * mapped.RowPitch as usize);
                    bgra.extend_from_slice(std::slice::from_raw_parts(start, stride));
                }
                Ok(Pixels {
                    width,
                    height,
                    bgra,
                })
            };
            self.context.Unmap(&staging, 0);
            result
        }
    }
}
