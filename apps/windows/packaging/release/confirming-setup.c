#define WIN32_LEAN_AND_MEAN
#define _WIN32_WINNT 0x0A00

#include <windows.h>
#include <bcrypt.h>
#include <knownfolders.h>
#include <shellapi.h>
#include <shlobj.h>
#include <strsafe.h>
#include <wincrypt.h>
#include <wintrust.h>
#include <wchar.h>
#include <softpub.h>
#include "setup-publisher.h"

#define PATH_LIMIT 32768
#include "setup-paths.h"
#include "setup-transition.h"

NTSYSAPI LONG NTAPI RtlGetVersion(OSVERSIONINFOW *version);

static BOOL verify_publisher(const WCHAR *path, HANDLE image) {
    GUID action = WINTRUST_ACTION_GENERIC_VERIFY_V2;
    WINTRUST_FILE_INFO file = {0};
    WINTRUST_DATA trust = {0};
    BYTE leaf[32];
    DWORD size = sizeof(leaf);
    WCHAR hex[65];
    BOOL matches = FALSE;

    file.cbStruct = sizeof(file);
    file.pcwszFilePath = path;
    file.hFile = image;
    trust.cbStruct = sizeof(trust);
    trust.dwUIChoice = WTD_UI_NONE;
    trust.fdwRevocationChecks = WTD_REVOKE_WHOLECHAIN;
    trust.dwUnionChoice = WTD_CHOICE_FILE;
    trust.pFile = &file;
    trust.dwStateAction = WTD_STATEACTION_VERIFY;
    trust.dwProvFlags = WTD_REVOCATION_CHECK_CHAIN_EXCLUDE_ROOT;
    if (WinVerifyTrust(INVALID_HANDLE_VALUE, &action, &trust) == ERROR_SUCCESS) {
        CRYPT_PROVIDER_DATA *provider = WTHelperProvDataFromStateData(trust.hWVTStateData);
        CRYPT_PROVIDER_SGNR *signer =
            provider ? WTHelperGetProvSignerFromChain(provider, 0, FALSE, 0) : NULL;
        PCCERT_CONTEXT cert = signer && signer->csCertChain ? signer->pasCertChain[0].pCert : NULL;
        if (cert && CryptHashCertificate2(BCRYPT_SHA256_ALGORITHM, 0, NULL, cert->pbCertEncoded,
                                         cert->cbCertEncoded, leaf, &size) && size == sizeof(leaf)) {
            for (DWORD i = 0; i < size; i++) {
                static const WCHAR digits[] = L"0123456789abcdef";
                hex[2 * i] = digits[leaf[i] >> 4];
                hex[2 * i + 1] = digits[leaf[i] & 0x0f];
            }
            hex[64] = L'\0';
            matches = lstrcmpW(hex, ATD_SETUP_PUBLISHER) == 0;
        }
    }
    trust.dwStateAction = WTD_STATEACTION_CLOSE;
    WinVerifyTrust(INVALID_HANDLE_VALUE, &action, &trust);
    return matches;
}

static BOOL expected_sha256(HANDLE image, const WCHAR *expected) {
    BCRYPT_ALG_HANDLE algorithm = NULL;
    BCRYPT_HASH_HANDLE hash = NULL;
    LARGE_INTEGER start = {0};
    BYTE block[64 * 1024];
    BYTE digest[32];
    WCHAR hex[65];
    DWORD count;
    BOOL match = FALSE;

    if (!SetFilePointerEx(image, start, NULL, FILE_BEGIN) ||
        BCryptOpenAlgorithmProvider(&algorithm, BCRYPT_SHA256_ALGORITHM, NULL, 0) != 0) {
        return FALSE;
    }
    if (BCryptCreateHash(algorithm, &hash, NULL, 0, NULL, 0, 0) != 0) goto done;
    for (;;) {
        if (!ReadFile(image, block, sizeof(block), &count, NULL)) goto done;
        if (!count) break;
        if (BCryptHashData(hash, block, count, 0) != 0) goto done;
    }
    if (BCryptFinishHash(hash, digest, sizeof(digest), 0) != 0) goto done;
    for (DWORD i = 0; i < sizeof(digest); i++) {
        static const WCHAR digits[] = L"0123456789abcdef";
        hex[2 * i] = digits[digest[i] >> 4];
        hex[2 * i + 1] = digits[digest[i] & 0x0f];
    }
    hex[64] = L'\0';
    match = lstrcmpW(hex, expected) == 0;
done:
    if (hash) BCryptDestroyHash(hash);
    BCryptCloseAlgorithmProvider(algorithm, 0);
    return match;
}

static DWORD run_verified(const WCHAR *path, WCHAR *command, const WCHAR *expected) {
    STARTUPINFOW startup = {0};
    PROCESS_INFORMATION process = {0};
    DWORD count;
    WCHAR resolved[PATH_LIMIT];
    HANDLE *parents = pin_parents(path, resolved, &count);
    if (!parents) return ERROR_CANT_ACCESS_FILE;

    DWORD status = ERROR_INVALID_IMAGE_HASH;
    HANDLE image = CreateFileW(resolved, GENERIC_READ, FILE_SHARE_READ, NULL, OPEN_EXISTING,
        FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_SEQUENTIAL_SCAN, NULL);
    if (image != INVALID_HANDLE_VALUE) {
        WCHAR actual[PATH_LIMIT];
        const DWORD length = GetFinalPathNameByHandleW(image, actual, PATH_LIMIT,
            FILE_NAME_NORMALIZED | VOLUME_NAME_GUID);
        if (length && length < PATH_LIMIT && !lstrcmpiW(actual, resolved) && plain_object(image, FALSE) &&
            verify_publisher(resolved, image) && expected_sha256(image, expected)) {
            startup.cb = sizeof(startup);
            status = CreateProcessW(actual, command, NULL, NULL, FALSE, 0, NULL, NULL,
                &startup, &process) ? ERROR_SUCCESS : GetLastError();
        }
        CloseHandle(image);
    } else {
        status = GetLastError();
    }
    close_parents(parents, count);
    if (status != ERROR_SUCCESS) return status;

    CloseHandle(process.hThread);
    if (WaitForSingleObject(process.hProcess, INFINITE) != WAIT_OBJECT_0 ||
        !GetExitCodeProcess(process.hProcess, &status)) {
        status = ERROR_INSTALL_FAILURE;
    }
    CloseHandle(process.hProcess);
    return status;
}

static DWORD unpack_resource(const WCHAR *path, WORD id) {
    HRSRC resource = FindResourceW(NULL, MAKEINTRESOURCEW(id), MAKEINTRESOURCEW(10));
    HGLOBAL loaded = resource ? LoadResource(NULL, resource) : NULL;
    const BYTE *bytes = loaded ? LockResource(loaded) : NULL;
    const DWORD size = resource ? SizeofResource(NULL, resource) : 0;
    if (!bytes || !size) return ERROR_INVALID_DATA;
    HANDLE output = CreateFileW(path, GENERIC_WRITE, 0, NULL, CREATE_NEW, FILE_ATTRIBUTE_NORMAL, NULL);
    if (output == INVALID_HANDLE_VALUE) return GetLastError();
    DWORD status = ERROR_SUCCESS;
    DWORD remaining = size;
    while (remaining) {
        DWORD count;
        const DWORD chunk = min(remaining, 1024 * 1024);
        if (!WriteFile(output, bytes, chunk, &count, NULL) || count != chunk) {
            status = ERROR_WRITE_FAULT;
            break;
        }
        remaining -= count;
        bytes += count;
    }
    if (!FlushFileBuffers(output) && status == ERROR_SUCCESS) status = GetLastError();
    CloseHandle(output);
    return status;
}

// Run the current release's ownership policy outside any installed package. The embedded
// worker and its signing leaf are fixed into this Setup before its final signature.
static DWORD preflight(const WCHAR *folder, const WCHAR *inner) {
    WCHAR program[PATH_LIMIT];
    WCHAR command[PATH_LIMIT];
    WCHAR resolved[PATH_LIMIT];
    DWORD count;
    if (FAILED(StringCchPrintfW(program, PATH_LIMIT, L"%s\\AtdOwnership.exe", folder)) ||
        FAILED(StringCchPrintfW(command, PATH_LIMIT, L"\"%s\" --check-install-owner \"%s\" %s",
                                program, inner, ATD_SETUP_SHA256)))
        return ERROR_FILENAME_EXCED_RANGE;
    HANDLE *parents = pin_parents(program, resolved, &count);
    if (!parents) return ERROR_CANT_ACCESS_FILE;
    DWORD status = unpack_resource(resolved, 302);
    if (status == ERROR_SUCCESS) {
        status = run_verified(program, command, ATD_SETUP_INTEGRATOR_SHA256);
        if (!DeleteFileW(resolved) && status == ERROR_SUCCESS) status = GetLastError();
    }
    close_parents(parents, count);
    return status;
}

static DWORD install(BOOL silent, BOOL check_only, const WCHAR **phase) {
    WCHAR *local = NULL;
    WCHAR folder[PATH_LIMIT];
    WCHAR program[PATH_LIMIT];
    WCHAR command[PATH_LIMIT];
    BYTE random[16];
    WCHAR suffix[33];
    DWORD status;

    *phase = L"Check Windows version";
    OSVERSIONINFOW os = {0};
    os.dwOSVersionInfoSize = sizeof(os);
    if (RtlGetVersion(&os) != 0 || os.dwMajorVersion < 10 || os.dwBuildNumber < 19044 ||
        (os.dwBuildNumber >= 22000 && os.dwBuildNumber < 22621)) return ERROR_OLD_WIN_VERSION;
    *phase = L"Prepare Velopack";
    if (FAILED(SHGetKnownFolderPath(&FOLDERID_LocalAppData, 0, NULL, &local))) return ERROR_PATH_NOT_FOUND;
    if (BCryptGenRandom(NULL, random, sizeof(random), BCRYPT_USE_SYSTEM_PREFERRED_RNG) != 0) {
        CoTaskMemFree(local);
        return ERROR_GEN_FAILURE;
    }
    for (unsigned int i = 0; i < sizeof(random); i++) {
        static const WCHAR digits[] = L"0123456789abcdef";
        suffix[2 * i] = digits[random[i] >> 4];
        suffix[2 * i + 1] = digits[random[i] & 0x0f];
    }
    suffix[32] = L'\0';
    if (FAILED(StringCchPrintfW(folder, PATH_LIMIT, L"%s\\Atd-Setup-%s", local, suffix)) ||
        FAILED(StringCchPrintfW(program, PATH_LIMIT, L"%s\\VelopackSetup.exe", folder)) ||
        FAILED(StringCchPrintfW(command, PATH_LIMIT, L"\"%s\"%s", program, silent ? L" --silent" : L""))) {
        CoTaskMemFree(local);
        return ERROR_FILENAME_EXCED_RANGE;
    }
    WCHAR fixed_temp[PATH_LIMIT];
    DWORD temp_count;
    HANDLE *local_parents = pin_parents(folder, fixed_temp, &temp_count);
    if (!local_parents) {
        CoTaskMemFree(local);
        return ERROR_CANT_ACCESS_FILE;
    }
    if (!CreateDirectoryW(fixed_temp, NULL)) {
        status = GetLastError();
        close_parents(local_parents, temp_count);
        CoTaskMemFree(local);
        return status;
    }
    DWORD count;
    HANDLE *temp_parents = pin_parents(program, fixed_temp, &count);
    close_parents(local_parents, temp_count);
    if (!temp_parents) {
        // No file was created. The unique staging directory can be inspected if
        // another process prevents us from acquiring its ordinary directory handle.
        CoTaskMemFree(local);
        return ERROR_CANT_ACCESS_FILE;
    }
    *phase = L"Extract the signed Velopack installer";
    status = unpack_resource(fixed_temp, 301);
    if (status == ERROR_SUCCESS) {
        *phase = L"Verify ownership of the existing Atd installation and its uninstall registration";
        status = preflight(folder, program);
    }
    if (status == ERROR_SUCCESS && !check_only) {
        *phase = L"Install Atd";
        status = run_verified(program, command, ATD_SETUP_SHA256);
    }
    DeleteFileW(fixed_temp);
    WCHAR *separator = wcsrchr(fixed_temp, L'\\');
    if (separator) *separator = L'\0';
    close_parents(temp_parents, count);
    if (separator) RemoveDirectoryW(fixed_temp);

    if (status == ERROR_SUCCESS && !check_only) {
        *phase = L"Confirm Windows system integration";
        if (FAILED(StringCchPrintfW(program, PATH_LIMIT, L"%s\\Atd\\current\\atd-install-integration.exe", local)) ||
            FAILED(StringCchPrintfW(command, PATH_LIMIT, L"\"%s\" --confirm-installed %s", program, ATD_SETUP_VERSION))) {
            status = ERROR_FILENAME_EXCED_RANGE;
        } else {
            status = run_verified(program, command, ATD_SETUP_INTEGRATOR_SHA256);
        }
    }
    CoTaskMemFree(local);
    return status;
}

static int setup_main(int argc, WCHAR **argv) {
    const BOOL silent = argc == 2 && lstrcmpW(argv[1], L"--silent") == 0;
    const BOOL check_only = argc == 2 && !lstrcmpW(argv[1], L"--check-install-owner");
    const WCHAR *phase = L"Read installer arguments";
    HANDLE transition = NULL;
    DWORD result = ERROR_BAD_ARGUMENTS;
    if (argc == 1 || silent || check_only) {
        phase = L"Acquire the per-user Atd installer transaction";
        result = begin_transition(&transition);
        if (result == ERROR_SUCCESS) result = install(silent, check_only, &phase);
    }
    if (transition) CloseHandle(transition);
    if (result != ERROR_SUCCESS) {
        WCHAR message[512];
        StringCchPrintfW(message, ARRAYSIZE(message), L"%s failed (Windows status %lu).", phase, result);
        HANDLE error = GetStdHandle(STD_ERROR_HANDLE);
        DWORD output;
        if (error != NULL && error != INVALID_HANDLE_VALUE) {
            char utf8[1536];
            int count = WideCharToMultiByte(CP_UTF8, 0, message, -1, utf8, sizeof(utf8), NULL, NULL);
            if (count > 1) {
                WriteFile(error, utf8, (DWORD)count - 1, &output, NULL);
                WriteFile(error, "\r\n", 2, &output, NULL);
            }
        } else if (!silent && !check_only) {
            MessageBoxW(NULL, message, L"Atd Setup", MB_OK | MB_ICONERROR);
        }
    }
    return (int)result;
}

int WINAPI wWinMain(HINSTANCE instance, HINSTANCE previous, PWSTR cmd, int show) {
    (void)instance;
    (void)previous;
    (void)cmd;
    (void)show;
    int count;
    WCHAR **args = CommandLineToArgvW(GetCommandLineW(), &count);
    if (!args) return ERROR_BAD_ARGUMENTS;
    int result = setup_main(count, args);
    LocalFree(args);
    return result;
}
