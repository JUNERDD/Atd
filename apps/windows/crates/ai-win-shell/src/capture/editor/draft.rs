use super::history::{Mark, Point, Region, Style, Tool};

const MAX_POINTS: usize = 4096;

pub(super) struct Draft {
    first: Point,
    last: Point,
    trace: Vec<Point>,
}

impl Draft {
    pub fn new(point: Point) -> Self {
        Self {
            first: point,
            last: point,
            trace: vec![point],
        }
    }

    pub fn update(&mut self, point: Point, tool: Tool) {
        self.last = point;
        if matches!(tool, Tool::Pen | Tool::Highlight)
            && self.trace.last().is_some_and(|last| *last != point)
        {
            if self.trace.len() < MAX_POINTS {
                self.trace.push(point);
            } else if let Some(last) = self.trace.last_mut() {
                *last = point;
            }
        }
    }

    pub fn region(&self) -> Region {
        Region::new(self.first, self.last)
    }

    pub fn mark(&self, tool: Tool, mut style: Style) -> Option<Mark> {
        let r = self.region();
        let area = r.width() > 0 && r.height() > 0;
        let moved = r.width() > 0 || r.height() > 0;
        Some(match tool {
            Tool::Crop if area => Mark::Crop(r),
            Tool::Rectangle if area => Mark::Rectangle(r, style),
            Tool::Ellipse if area => Mark::Ellipse(r, style),
            Tool::Arrow if moved => Mark::Arrow(self.first, self.last, style),
            Tool::Line if moved => Mark::Line(self.first, self.last, style),
            Tool::Pen if moved => Mark::Pen(self.trace.clone(), style, false),
            Tool::Highlight if moved => {
                style.width = (style.width * 3).max(12);
                Mark::Pen(self.trace.clone(), style, true)
            }
            Tool::Mosaic if area => Mark::Mosaic(r, (style.width * 4).clamp(8, 48)),
            Tool::Spotlight if area => Mark::Spotlight(r),
            _ => return None,
        })
    }
}
