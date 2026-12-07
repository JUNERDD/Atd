// Compiled and run by the signed installer build. Pass two new paths in its private scratch root.
#define WIN32_LEAN_AND_MEAN
#define _WIN32_WINNT 0x0A00
#include <windows.h>
#include <strsafe.h>
#include <wchar.h>
#define PATH_LIMIT 32768
#include "../packaging/release/setup-paths.h"
#include "../packaging/release/setup-transition.h"

int wmain(int argc, WCHAR **argv) {
    if (argc != 3 || !CreateDirectoryW(argv[1], NULL)) return 1;
    WCHAR child[PATH_LIMIT], resolved[PATH_LIMIT];
    if (FAILED(StringCchPrintfW(child, PATH_LIMIT, L"%s\\probe", argv[1]))) return 2;
    DWORD count;
    // No open file underneath this directory could account for a rename denial.
    HANDLE *parents = pin_parents(child, resolved, &count);
    if (!parents) return 3;
    BOOL moved = MoveFileW(argv[1], argv[2]);
    DWORD denied = GetLastError();
    close_parents(parents, count);
    if (moved || denied != ERROR_SHARING_VIOLATION) return 4;
    if (!MoveFileW(argv[1], argv[2]) || !RemoveDirectoryW(argv[2])) return 5;
    HANDLE one = NULL, two = NULL;
    if (begin_transition(&one) != ERROR_SUCCESS || !one) return 6;
    if (begin_transition(&two) != ERROR_INSTALL_ALREADY_RUNNING || two) return 7;
    CloseHandle(one);
    if (begin_transition(&two) != ERROR_SUCCESS || !two) return 8;
    CloseHandle(two);
    wprintf(L"Empty directory rename: Win32 %lu while held, success after release. Installer transition excludes a contender and permits retry.\n", denied);
    return 0;
}
