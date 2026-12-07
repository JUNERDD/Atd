use super::*;

pub(super) fn check(fixture: &mut Fixture, env: &Value, ids: &[Value]) {
    let context = json!({"kind":"screenContext","targetRefIds":[],"includeShared":true,"limit":2});
    let shared = fixture.sharing.handle(&context, env, &|| false).unwrap();
    let sources = shared["sources"].as_array().unwrap();
    let cursor = shared["sharedSources"].as_array().unwrap();
    assert_eq!(sources.len(), 2);
    assert_eq!(cursor.len(), 4);
    assert!(
        ids.iter()
            .all(|id| cursor.iter().any(|check| check["sourceId"] == *id))
    );
    assert!(cursor.iter().all(|entry| entry["sequence"] == 0));
    let omitted: Vec<_> = cursor
        .iter()
        .filter(|position| {
            !sources
                .iter()
                .any(|frame| frame["sourceId"] == position["sourceId"])
        })
        .map(|position| position["sourceId"].clone())
        .collect();
    assert_eq!(omitted.len(), 2);
    // Match the service: advance the cursor only for an image this response actually carries.
    let after: Vec<_> = cursor
        .iter()
        .map(|position| {
            let sequence = sources
                .iter()
                .find(|frame| {
                    frame["sourceId"] == position["sourceId"] && frame["state"] == "frame"
                })
                .map_or_else(
                    || position["sequence"].clone(),
                    |frame| frame["sequence"].clone(),
                );
            json!({"sourceId":position["sourceId"],"sequence":sequence})
        })
        .collect();
    let deadline = Instant::now() + Duration::from_secs(15);
    loop {
        let next = fixture
            .sharing
            .handle(
                &json!({"kind":"screenShare","mode":"read","timeoutMs":0,"after":after}),
                env,
                &|| false,
            )
            .unwrap();
        let next = next["sources"].as_array().unwrap();
        if omitted.iter().all(|id| {
            next.iter()
                .any(|frame| frame["sourceId"] == *id && frame["state"] == "frame")
        }) {
            break;
        }
        assert!(
            Instant::now() < deadline,
            "the omitted sources did not yield their first image"
        );
        thread::sleep(Duration::from_millis(25));
    }
}
