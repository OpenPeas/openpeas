// couchship-apart <program> [arguments…]
//
// Becomes <program>, answering for itself. macOS asks the person before a program reads Photos,
// Music, Desktop, Documents, Downloads or a network volume, and puts the question in the name of the
// app that program was started by. Claude Code started by CouchShip was asked about, and allowed, as
// "CouchShip", which reads none of those (2026-12-13). Started through this, the question carries
// Claude Code's own name and its answer is Claude Code's alone. Claude's desktop app starts Claude
// Code the same way.
//
// Same process from start to end (POSIX_SPAWN_SETEXEC): its number, folder, environment, terminal,
// group and open files stay, so whoever started it waits for it and stops it as before.

#include <dlfcn.h>
#include <errno.h>
#include <spawn.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>

extern char **environ;

int main(int argc, char **argv) {
    if (argc < 2) {
        fprintf(stderr, "usage: couchship-apart <program> [arguments...]\n");
        return 64;
    }
    posix_spawnattr_t attr;
    int e = posix_spawnattr_init(&attr);
    if (e == 0) {
        // Looked up, not linked: a macOS without it still starts the program.
        int (*disclaim)(posix_spawnattr_t *, int) =
            (int (*)(posix_spawnattr_t *, int))dlsym(RTLD_DEFAULT, "responsibility_spawnattrs_setdisclaim");
        if (disclaim == NULL || disclaim(&attr, 1) != 0)
            fprintf(stderr, "couchship-apart: this macOS cannot set it apart\n");
        e = posix_spawnattr_setflags(&attr, POSIX_SPAWN_SETEXEC);
        if (e == 0) e = posix_spawnp(NULL, argv[1], NULL, &attr, argv + 1, environ);
    }
    // Only here when it did not start.
    fprintf(stderr, "couchship-apart: %s: %s\n", argv[1], strerror(e));
    return e == ENOENT ? 127 : 126;
}
