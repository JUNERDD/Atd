use super::*;

const WIDTH: u32 = 24;
const VISIBLE: u32 = 80;

fn frame(rows: impl IntoIterator<Item = u16>, add_edges: bool) -> Pixels {
    let mut markers: Vec<_> = rows.into_iter().collect();
    if add_edges {
        markers.splice(0..0, 60000..60008);
        markers.extend(61000..61006);
    }
    let bgra = markers
        .iter()
        .flat_map(|&row| (0..WIDTH).flat_map(move |x| [row as u8, (row >> 8) as u8, x as u8, 255]))
        .collect();
    Pixels {
        width: WIDTH,
        height: markers.len() as u32,
        bgra,
    }
}

fn rolling(start: u16, edges: bool) -> Pixels {
    frame(start..start + VISIBLE as u16, edges)
}

fn markers(frame: &Pixels) -> Vec<u16> {
    frame
        .bgra
        .chunks_exact(frame.width as usize * 4)
        .map(|row| u16::from_le_bytes([row[0], row[1]]))
        .collect()
}

#[test]
fn stitches_both_directions_and_keeps_header_and_footer_once() {
    let mut stitch = Stitch::new(rolling(20, true)).unwrap();
    assert_eq!(stitch.push(rolling(38, true)).unwrap(), Progress::Grew);
    assert_eq!(stitch.push(rolling(26, true)).unwrap(), Progress::Still);
    assert_eq!(stitch.push(rolling(9, true)).unwrap(), Progress::Grew);
    let result = stitch.finish();
    let expected: Vec<_> = (60000..60008).chain(9..118).chain(61000..61006).collect();
    assert_eq!(markers(&result), expected);
    assert_eq!(
        result.bgra.len(),
        result.width as usize * result.height as usize * 4
    );
}

#[test]
fn leaves_unmatched_frames_out_and_resumes_again_from_verified_overlap() {
    let mut stitch = Stitch::new(rolling(0, false)).unwrap();
    assert_eq!(
        stitch.push(rolling(700, false)).unwrap(),
        Progress::Unmatched
    );
    assert_eq!(
        stitch.push(rolling(74, false)).unwrap(),
        Progress::Unmatched
    );
    assert_eq!(stitch.push(rolling(22, false)).unwrap(), Progress::Grew);
    assert_eq!(markers(&stitch.finish()), (0..102).collect::<Vec<_>>());
}

#[test]
fn refuses_ambiguous_repeating_rows_and_does_not_synthesize_progress() {
    let a = frame((0..108).map(|row| (row % 17) as u16), false);
    let b = frame((5..113).map(|row| (row % 17) as u16), false);
    let reference = markers(&a);
    let mut stitch = Stitch::new(a).unwrap();
    assert_eq!(stitch.push(b).unwrap(), Progress::Unmatched);
    assert_eq!(markers(&stitch.finish()), reference);
}

#[test]
fn keeps_only_the_rows_that_fit_the_budget_and_never_grows_again() {
    let mut stitch = Stitch::new(rolling(0, true)).unwrap();
    let budget = WIDTH as usize * (VISIBLE as usize + 14 + 10);
    assert_eq!(
        stitch
            .push_budgeted(rolling(22, true), || false, budget)
            .unwrap(),
        Progress::Limit
    );
    assert_eq!(stitch.push(rolling(23, true)).unwrap(), Progress::Limit);
    assert_eq!(stitch.finish().height, VISIBLE + 14 + 10);
}

#[test]
fn checks_buffer_size_geometry_and_cancellation_before_committing() {
    use std::cell::Cell;
    assert!(
        Stitch::new(Pixels {
            width: 16384,
            height: 16384,
            bgra: Vec::new()
        })
        .is_err()
    );
    assert!(
        Stitch::new(Pixels {
            width: 8,
            height: 8,
            bgra: Vec::new()
        })
        .is_err()
    );
    assert_eq!(
        Stitch::new_cancellable(rolling(0, false), || true)
            .err()
            .as_deref(),
        Some(CANCELLED)
    );
    let mut stitch = Stitch::new(rolling(0, false)).unwrap();
    let checks = Cell::new(0);
    let cancel = || {
        checks.set(checks.get() + 1);
        checks.get() > 6
    };
    assert_eq!(
        stitch
            .push_cancellable(rolling(15, false), cancel)
            .unwrap_err(),
        CANCELLED
    );
    assert!(stitch.push(frame(0..4, false)).is_err());
    assert_eq!(
        markers(&stitch.finish()),
        (0..VISIBLE as u16).collect::<Vec<_>>()
    );
}
