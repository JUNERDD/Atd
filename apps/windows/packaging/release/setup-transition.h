// Shared with the native installer admission fixture. The last handle in the
// transaction controls admission, including across the two Velopack processes.
#include <sddl.h>

static DWORD begin_transition(HANDLE *guard) {
    HANDLE token = NULL;
    TOKEN_USER *user = NULL;
    LPWSTR sid = NULL;
    PSECURITY_DESCRIPTOR descriptor = NULL;
    DWORD bytes = 0;
    DWORD status = ERROR_SUCCESS;
    WCHAR name[256];
    WCHAR sddl[256];
    *guard = NULL;
    if (!OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &token)) return GetLastError();
    if (GetTokenInformation(token, TokenUser, NULL, 0, &bytes) ||
        GetLastError() != ERROR_INSUFFICIENT_BUFFER || !bytes) {
        status = ERROR_INVALID_DATA;
        goto done;
    }
    user = HeapAlloc(GetProcessHeap(), 0, bytes);
    if (!user) {
        status = ERROR_OUTOFMEMORY;
        goto done;
    }
    if (!GetTokenInformation(token, TokenUser, user, bytes, &bytes) ||
        !ConvertSidToStringSidW(user->User.Sid, &sid)) {
        status = GetLastError();
        goto done;
    }
    if (FAILED(StringCchPrintfW(name, ARRAYSIZE(name), L"Global\\Atd.InstallTransition.Release.%s", sid)) ||
        FAILED(StringCchPrintfW(sddl, ARRAYSIZE(sddl), L"D:P(A;;GA;;;%s)", sid))) {
        status = ERROR_INSUFFICIENT_BUFFER;
        goto done;
    }
    if (!ConvertStringSecurityDescriptorToSecurityDescriptorW(
        sddl, SDDL_REVISION_1, &descriptor, NULL)) {
        status = GetLastError();
        goto done;
    }
    SECURITY_ATTRIBUTES attributes = { sizeof(SECURITY_ATTRIBUTES), descriptor, FALSE };
    SetLastError(ERROR_SUCCESS);
    *guard = CreateMutexW(&attributes, FALSE, name);
    status = GetLastError();
    if (*guard && status == ERROR_ALREADY_EXISTS) {
        CloseHandle(*guard);
        *guard = NULL;
        status = ERROR_INSTALL_ALREADY_RUNNING;
    } else if (*guard) {
        status = ERROR_SUCCESS;
    }
done:
    if (descriptor) LocalFree(descriptor);
    if (sid) LocalFree(sid);
    if (user) HeapFree(GetProcessHeap(), 0, user);
    CloseHandle(token);
    return status;
}
