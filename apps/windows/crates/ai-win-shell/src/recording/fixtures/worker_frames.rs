use crate::{
    Graphics::Capture::GraphicsCaptureItem,
    platform::{Device, Media, attach_media},
};
use std::{
    sync::{Arc, atomic::Ordering},
    thread::Thread,
};

pub struct Selected(Arc<Media>);

impl Selected {
    pub fn new(item: GraphicsCaptureItem, _: &Thread) -> Result<Self, ()> {
        attach_media(item.0.clone());
        Ok(Self(item.0))
    }

    pub fn dimensions(&self) -> (u32, u32) {
        (2, 2)
    }

    pub fn closed(&self) -> bool {
        false
    }

    pub fn open(&self, _: &Device, _: &Thread) -> Result<Live, ()> {
        Ok(Live(self.0.sources.fetch_add(1, Ordering::Relaxed) + 1))
    }
}

pub struct Live(u8);
impl Live {
    pub fn read(&self, _: &Device) -> Result<Option<Vec<u8>>, ()> {
        Ok(Some(vec![self.0; 16]))
    }
}

pub fn fit(pixels: Vec<u8>, _: u32, _: u32) -> Vec<u8> {
    pixels
}
