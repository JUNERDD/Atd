use super::*;
#[test]
fn crop_and_history_preserve_original_pixels_and_discard_redo_on_branch() {
    let mut doc = History::new(Pixels {
        width: 8,
        height: 8,
        bgra: vec![40; 256],
    })
    .unwrap();
    let crop = Region::new(Point { x: 2, y: 1 }, Point { x: 7, y: 6 });
    assert!(doc.push(Mark::Crop(crop)));
    assert!(doc.push(Mark::Mosaic(crop, 4)));
    let edited = doc.render(i32::MAX, None).unwrap();
    assert_eq!((edited.width, edited.height), (5, 5));
    doc.undo();
    doc.undo();
    assert_eq!(doc.render(i32::MAX, None).unwrap().bgra, vec![40; 256]);
    assert!(doc.can_redo());
    assert!(doc.push(Mark::Crop(crop)));
    assert!(!doc.can_redo());
    assert_eq!(doc.crop(), crop);
}

#[test]
fn opaque_mosaic_preview_crops_flattens_and_never_preserves_original_values() {
    let source = |secret| {
        let mut pixels = Pixels {
            width: 8,
            height: 8,
            bgra: vec![14; 8 * 8 * 4],
        };
        for y in 2..6 {
            for x in 2..6 {
                let off = ((y * 8 + x) * 4) as usize;
                pixels.bgra[off..off + 4].copy_from_slice(&[secret, secret, secret, 255]);
            }
        }
        pixels
    };
    let masked = Region::new(Point { x: 2, y: 2 }, Point { x: 6, y: 6 });
    let crop = Region::new(Point { x: 1, y: 1 }, Point { x: 7, y: 7 });
    let exercise = |secret| {
        let mut history = History::new(source(secret)).unwrap();
        assert!(history.push(Mark::Crop(crop)));
        assert!(history.push(Mark::Mosaic(crop, 3)));
        let preview = history
            .render(i32::MAX, Some(&Mark::SensitiveMosaic(vec![masked])))
            .unwrap();
        assert!(history.push(Mark::SensitiveMosaic(vec![masked])));
        let applied = history.render(i32::MAX, None).unwrap();
        assert_eq!(preview.bgra, applied.bgra);
        history.undo();
        assert_ne!(history.render(i32::MAX, None).unwrap().bgra, applied.bgra);
        applied.bgra
    };
    assert_eq!(exercise(222), exercise(87));
}

#[test]
fn reopening_a_saved_image_preserves_only_applied_ordinary_marks() {
    let image = Pixels {
        width: 16,
        height: 16,
        bgra: vec![11; 16 * 16 * 4],
    };
    let mut first = History::new(image).unwrap();
    let rect = Region::new(Point { x: 1, y: 1 }, Point { x: 14, y: 14 });
    first.push(Mark::Rectangle(rect, Style::default()));
    let saved = first.render(i32::MAX, None).unwrap();
    let snapshot = first.snapshot();
    assert_eq!(snapshot.retained_pixels(), 256);
    let mut reopened = snapshot.open();
    assert_eq!(reopened.render(i32::MAX, None).unwrap().bgra, saved.bgra);
    reopened.undo();
    assert_eq!(
        reopened.render(i32::MAX, None).unwrap().bgra,
        vec![11; 16 * 16 * 4]
    );
}

#[test]
fn reopening_after_redaction_cannot_undo_into_the_original_source() {
    let image = Pixels {
        width: 16,
        height: 16,
        bgra: vec![220; 16 * 16 * 4],
    };
    let mut first = History::new(image).unwrap();
    let rect = Region::new(Point { x: 2, y: 2 }, Point { x: 14, y: 14 });
    assert!(first.push(Mark::Crop(rect)));
    assert!(first.push(Mark::Rectangle(rect, Style::default())));
    assert!(first.flatten_sensitive(vec![rect]).is_ok());
    let safe = first.render(i32::MAX, None).unwrap();
    assert!(
        safe.bgra
            .as_chunks::<4>()
            .0
            .iter()
            .all(|p| p[0] == 34 || p[0] == 46)
    );
    assert!(!first.can_undo());
    first.push(Mark::Ellipse(first.bounds(), Style::default()));
    let mut reopened = first.snapshot().open();
    assert_eq!(reopened.bounds().width(), 12);
    reopened.undo();
    assert_eq!(reopened.render(i32::MAX, None).unwrap().bgra, safe.bgra);
    reopened.undo();
    assert_eq!(reopened.render(i32::MAX, None).unwrap().bgra, safe.bgra);
}

#[test]
fn ordinary_command_rechecks_the_exact_image_and_never_forgets_a_known_candidate() {
    let image = Pixels {
        width: 16,
        height: 16,
        bgra: vec![224; 16 * 16 * 4],
    };
    let mut history = History::new(image).unwrap();
    let secret = Region::new(Point { x: 5, y: 5 }, Point { x: 12, y: 12 });
    assert!(history.can_export());

    let scanned = history.review.start_scan();
    history.review.finish_scan(scanned, true, vec![secret]);
    assert!(!history.can_export());

    // The OCR view may be dismissed without mutating this image. An unsuccessful rescan has
    // no FinishScan and cannot replace a retained finding or authenticate this image.
    let failed = history.review.start_scan();
    assert!(!history.can_export());
    assert_eq!(history.review.known(), &[secret]);
    assert!(history.push(Mark::Rectangle(history.bounds(), Style::default())));
    history.review.finish_scan(failed, true, vec![]);
    assert!(
        !history.can_export(),
        "a result for the previous revision is stale"
    );
    let incomplete = history.review.start_scan();
    history.review.finish_scan(incomplete, false, vec![]);
    assert!(!history.can_export());
    let missed = history.review.start_scan();
    history.review.finish_scan(missed, true, vec![]);
    assert!(
        !history.can_export(),
        "a successful scan cannot unhide an existing finding"
    );

    assert!(history.flatten_sensitive(vec![secret]).is_ok());
    assert!(
        !history.can_export(),
        "the flattened snapshot still requires review"
    );
    let complete = history.review.start_scan();
    history.review.finish_scan(complete, true, vec![]);
    assert!(history.can_export());
    assert!(history.snapshot().open().can_export());
    assert!(history.push(Mark::Rectangle(history.bounds(), Style::default())));
    assert!(
        !history.can_export(),
        "a new annotation changes reviewed pixels"
    );
}
