static BOOL plain_object(HANDLE handle, BOOL directory) {
    FILE_ATTRIBUTE_TAG_INFO tag;
    return GetFileInformationByHandleEx(handle, FileAttributeTagInfo, &tag, sizeof(tag)) &&
        !(tag.FileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) &&
        !!(tag.FileAttributes & FILE_ATTRIBUTE_DIRECTORY) == directory;
}

static BOOL drive_absolute(const WCHAR *path) {
    return ((path[0] >= L'A' && path[0] <= L'Z') || (path[0] >= L'a' && path[0] <= L'z')) &&
        path[1] == L':' && path[2] == L'\\';
}

static void close_parents(HANDLE *parents, DWORD count) {
    while (count) CloseHandle(parents[--count]);
    HeapFree(GetProcessHeap(), 0, parents);
}

// Beginning with the volume root, hold each ordinary directory with no write or
// delete sharing. Resolving the next component cannot follow a replaced ancestor.
static HANDLE open_directory(const WCHAR *path) {
    HANDLE handle = CreateFileW(path, FILE_READ_ATTRIBUTES | FILE_LIST_DIRECTORY, FILE_SHARE_READ, NULL,
        OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT, NULL);
    if (handle == INVALID_HANDLE_VALUE) return NULL;
    if (plain_object(handle, TRUE)) return handle;
    CloseHandle(handle);
    return NULL;
}

static HANDLE *pin_parents(const WCHAR *path, WCHAR *resolved, DWORD *count) {
    WCHAR normal[PATH_LIMIT];
    const DWORD length = GetFullPathNameW(path, PATH_LIMIT, normal, NULL);
    *count = 0;
    if (!length || length >= PATH_LIMIT || !drive_absolute(normal) || lstrcmpiW(path, normal))
        return NULL;
    const WCHAR volume[] = { normal[0], L':', L'\\', L'\0' };
    if (GetDriveTypeW(volume) != DRIVE_FIXED) return NULL;

    HANDLE *parents = HeapAlloc(GetProcessHeap(), 0, ((SIZE_T)length + 1) * sizeof(HANDLE));
    if (!parents) return NULL;
    const HANDLE root = open_directory(volume);
    if (!root) goto fail;
    parents[(*count)++] = root;
    const DWORD root_len = GetFinalPathNameByHandleW(root, resolved, PATH_LIMIT,
        FILE_NAME_NORMALIZED | VOLUME_NAME_GUID);
    if (!root_len || root_len >= PATH_LIMIT || resolved[root_len - 1] != L'\\' ||
        FAILED(StringCchCatW(resolved, PATH_LIMIT, normal + 3))) goto fail;

    // Resolve below this fixed volume GUID, so changes to DOS drive mappings or
    // junctions cannot send later lookups to a different root.
    for (DWORD end = root_len; resolved[end]; end++) {
        if (resolved[end] != L'\\') continue;
        resolved[end] = L'\0';
        HANDLE next = open_directory(resolved);
        resolved[end] = L'\\';
        if (!next) goto fail;
        parents[(*count)++] = next;
    }
    return parents;
fail:
    close_parents(parents, *count);
    return NULL;
}
