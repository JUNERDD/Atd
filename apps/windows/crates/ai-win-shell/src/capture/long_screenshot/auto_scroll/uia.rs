use super::{CHANGED, END, Target, UNAVAILABLE};
use std::time::{Duration, Instant};
use windows::Win32::{
    Foundation::HWND,
    System::{
        Com::{
            CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED, CoCreateInstance, CoInitializeEx,
            CoUninitialize,
        },
        Variant::{VT_BOOL, VariantClear},
    },
    UI::Accessibility::{
        CUIAutomation8, IUIAutomation2, IUIAutomationElement, IUIAutomationScrollPattern,
        ScrollAmount_NoAmount, ScrollAmount_SmallIncrement, UIA_IsPasswordPropertyId,
        UIA_IsScrollPatternAvailablePropertyId, UIA_PROPERTY_ID, UIA_ScrollPatternId,
    },
};

const MAX_ANCESTORS: usize = 24;

pub(super) fn run(
    target: Target,
    current: &impl Fn() -> bool,
    wait: impl Fn() -> bool,
    publish: impl Fn() -> bool,
) -> Result<(), String> {
    active(current)?;
    let _apartment = Apartment::open()?;
    let automation = connect()?;
    let authorized = bind(&automation, target, current)?;
    if !publish() {
        return Ok(());
    }
    while wait() {
        active(current)?;
        let next = bind(&automation, target, current)?;
        if !same(&automation, &authorized.focus, &next.focus)?
            || !same(&automation, &authorized.control, &next.control)?
        {
            return Err(CHANGED.into());
        }
        active(current)?;
        // SAFETY: The independently selected and continuously verified foreground window owns
        // this exact UIA node. Check its provider status without reading any contents.
        let percent =
            unsafe { next.scroll.CurrentVerticalScrollPercent() }.map_err(|_| UNAVAILABLE)?;
        if !(0.0..100.0).contains(&percent) {
            return Err(END.into());
        }
        active(current)?;
        // SAFETY: A one-step vertical increment goes to the verified foreground UIA object.
        // There is no cursor movement, synthetic input, focus change, or fallback to other APIs.
        unsafe {
            next.scroll
                .Scroll(ScrollAmount_NoAmount, ScrollAmount_SmallIncrement)
        }
        .map_err(|_| UNAVAILABLE)?;
        active(current)?;
        // SAFETY: Read only the same scrolling control's new position.
        let after =
            unsafe { next.scroll.CurrentVerticalScrollPercent() }.map_err(|_| UNAVAILABLE)?;
        if !(percent..=100.0).contains(&after) || after == percent {
            return Err(END.into());
        }
        if !publish() {
            break;
        }
    }
    Ok(())
}

struct Binding {
    focus: IUIAutomationElement,
    control: IUIAutomationElement,
    scroll: IUIAutomationScrollPattern,
}

fn bind(
    automation: &IUIAutomation2,
    target: Target,
    current: &impl Fn() -> bool,
) -> Result<Binding, String> {
    let deadline = Instant::now() + Duration::from_secs(2);
    let within_budget = || current() && Instant::now() < deadline;
    let current = &within_budget;
    active(current)?;
    // SAFETY: The opaque handle came from Windows and passed exact foreground validation.
    let window = unsafe { automation.ElementFromHandle(HWND(target.hwnd as *mut _)) }
        .map_err(|_| UNAVAILABLE)?;
    active(current)?;
    // SAFETY: Read the focused provider's identity, without control text or input values.
    let focus = unsafe { automation.GetFocusedElement() }.map_err(|_| UNAVAILABLE)?;
    active(current)?;
    // SAFETY: The system UIA instance and walker belong to the worker's MTA.
    let walker = unsafe { automation.ControlViewWalker() }.map_err(|_| UNAVAILABLE)?;
    let mut node = focus.clone();
    let mut candidate = None;
    for _ in 0..MAX_ANCESTORS {
        active(current)?;
        examine(&node, target.identity.pid())?;
        active(current)?;
        if bool_property(&node, UIA_IsScrollPatternAvailablePropertyId)? {
            active(current)?;
            // SAFETY: The validated element says its ScrollPattern is available. A failing
            // provider aborts this attempt rather than selecting a less-specific ancestor.
            let scroll = unsafe {
                node.GetCurrentPatternAs::<IUIAutomationScrollPattern>(UIA_ScrollPatternId)
            }
            .map_err(|_| UNAVAILABLE)?;
            active(current)?;
            // SAFETY: Inspect only whether the verified element can scroll vertically.
            let scrollable = unsafe { scroll.CurrentVerticallyScrollable() }
                .map_err(|_| UNAVAILABLE)?
                .as_bool();
            if scrollable {
                if candidate.is_some() {
                    return Err(UNAVAILABLE.into());
                }
                candidate = Some((node.clone(), scroll));
            }
        }
        active(current)?;
        if same(automation, &node, &window)? {
            let (control, scroll) = candidate.ok_or(UNAVAILABLE)?;
            return Ok(Binding {
                focus,
                control,
                scroll,
            });
        }
        active(current)?;
        // SAFETY: Move only up this verified GUI element's ancestry; no document content is read.
        node = unsafe { walker.GetParentElement(&node) }.map_err(|_| UNAVAILABLE)?;
    }
    Err(UNAVAILABLE.into())
}

fn examine(element: &IUIAutomationElement, pid: u32) -> Result<(), String> {
    // SAFETY: All properties here are structural/protection metadata, not values, names or text.
    unsafe {
        if element.CurrentProcessId().map_err(|_| UNAVAILABLE)? as u32 != pid
            || element
                .CurrentIsOffscreen()
                .map_err(|_| UNAVAILABLE)?
                .as_bool()
            || !element
                .CurrentIsEnabled()
                .map_err(|_| UNAVAILABLE)?
                .as_bool()
        {
            return Err(UNAVAILABLE.into());
        }
    }
    if bool_property(element, UIA_IsPasswordPropertyId)? {
        return Err(UNAVAILABLE.into());
    }
    Ok(())
}

fn bool_property(
    element: &IUIAutomationElement,
    property: UIA_PROPERTY_ID,
) -> Result<bool, String> {
    // SAFETY: Read a provider-supplied structural BOOL, never text or control values, and clear
    // the initialized result even when the provider omitted the property.
    unsafe {
        let mut value = element
            .GetCurrentPropertyValueEx(property, true)
            .map_err(|_| UNAVAILABLE)?;
        let inner = &*value.Anonymous.Anonymous;
        let result = if inner.vt == VT_BOOL {
            Some(inner.Anonymous.boolVal.0 != 0)
        } else {
            None
        };
        let _ = VariantClear(&mut value);
        result.ok_or(UNAVAILABLE.into())
    }
}

fn same(
    automation: &IUIAutomation2,
    a: &IUIAutomationElement,
    b: &IUIAutomationElement,
) -> Result<bool, String> {
    // SAFETY: Both COM references are owned by this MTA.
    unsafe { automation.CompareElements(a, b) }
        .map(|same| same.as_bool())
        .map_err(|_| UNAVAILABLE.into())
}

fn active(current: &impl Fn() -> bool) -> Result<(), String> {
    current().then_some(()).ok_or_else(|| CHANGED.into())
}

fn connect() -> Result<IUIAutomation2, String> {
    // SAFETY: Connect to the system UIA client on this dedicated initialized MTA. A stalled
    // external provider has a bounded connection/transaction time and never blocks the UI STA.
    unsafe {
        let automation: IUIAutomation2 =
            CoCreateInstance(&CUIAutomation8, None, CLSCTX_INPROC_SERVER)
                .map_err(|_| UNAVAILABLE)?;
        automation
            .SetConnectionTimeout(200)
            .map_err(|_| UNAVAILABLE)?;
        automation
            .SetTransactionTimeout(400)
            .map_err(|_| UNAVAILABLE)?;
        Ok(automation)
    }
}

struct Apartment;

impl Apartment {
    fn open() -> Result<Self, String> {
        // SAFETY: The worker owns an independent dedicated COM apartment.
        unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) }
            .ok()
            .map_err(|_| UNAVAILABLE)?;
        Ok(Self)
    }
}

impl Drop for Apartment {
    fn drop(&mut self) {
        // SAFETY: The COM client and its objects dropped before balancing initialization.
        unsafe { CoUninitialize() };
    }
}
