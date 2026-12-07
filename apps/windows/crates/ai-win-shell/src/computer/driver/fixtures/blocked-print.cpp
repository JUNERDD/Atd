// Build only as the private driver sibling for run-blocked-print.mjs.
#include <windows.h>
#include <cstdint>
#include <fstream>
#include <string>
#include <thread>

static WNDPROC original;

static LRESULT CALLBACK fixture_window(HWND hwnd, UINT message, WPARAM w, LPARAM l) {
    if (message == WM_PRINT || message == WM_PRINTCLIENT) {
        std::ofstream("entered-print.txt") << GetCurrentProcessId();
        Sleep(30000);
        return 0;
    }
    return CallWindowProcW(original, hwnd, message, w, l);
}

static bool write_ready(HANDLE output) {
    char generation[32] = {};
    if (GetEnvironmentVariableA("AI_COMPUTER_DRIVER_GENERATION", generation, sizeof(generation)) == 0)
        return false;
    std::string json = std::string(R"({"kind":"event","event":{"type":"ready","payload":{"protocolVersion":2,"generation":)") +
        generation + R"(,"capabilities":[]}}})";
    const auto size = static_cast<uint32_t>(json.size());
    const BYTE prefix[] = {BYTE(size >> 24), BYTE(size >> 16), BYTE(size >> 8), BYTE(size)};
    DWORD written = 0;
    return WriteFile(output, prefix, 4, &written, nullptr) && written == 4 &&
        WriteFile(output, json.data(), size, &written, nullptr) && written == size;
}

int main() {
    // Both ends of this test belong to the fixture. No application or desktop is sampled.
    HWND window = CreateWindowExW(0, L"STATIC", L"Atd blocked print fixture", WS_POPUP,
        0, 0, 16, 16, nullptr, nullptr, nullptr, nullptr);
    if (!window) return 2;
    original = reinterpret_cast<WNDPROC>(SetWindowLongPtrW(window, GWLP_WNDPROC,
        reinterpret_cast<LONG_PTR>(fixture_window)));
    if (!original || !write_ready(GetStdHandle(STD_OUTPUT_HANDLE))) return 3;
    std::thread capture([window]() {
        char first_byte;
        DWORD read = 0;
        if (!ReadFile(GetStdHandle(STD_INPUT_HANDLE), &first_byte, 1, &read, nullptr) || read != 1)
            ExitProcess(4);
        HDC dc = CreateCompatibleDC(nullptr);
        HBITMAP bitmap = CreateBitmap(16, 16, 1, 32, nullptr);
        HGDIOBJ previous = SelectObject(dc, bitmap);
        PrintWindow(window, dc, PW_RENDERFULLCONTENT);
        SelectObject(dc, previous);
        DeleteObject(bitmap);
        DeleteDC(dc);
        PostMessageW(window, WM_CLOSE, 0, 0);
    });
    MSG msg = {};
    while (IsWindow(window) && GetMessageW(&msg, nullptr, 0, 0) > 0) {
        TranslateMessage(&msg);
        DispatchMessageW(&msg);
    }
    capture.join();
    return 0;
}
