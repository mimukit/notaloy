// Starts the app again without a window, which gives back the memory that a window took.
// A new process rather than `execv`: Bloodcast found that macOS refuses a menu bar item after `execv`.
// The idea is from its rest mode; the code is not.
#import "bridge.h"
#include <crt_externs.h>
#include <mach-o/dyld.h>
#include <spawn.h>

// The number of a pipe that closes when the process before this one is gone.
#define WAIT_FD "NOTALOY_WAIT_FD"

// Waits until the process before this one is gone, with its hotkey and its icon. An ordinary start does not wait.
void nt_wait_for_parent(void) {
    const char *fd = getenv(WAIT_FD);
    if (!fd) return;
    char byte;
    while (read(atoi(fd), &byte, 1) < 0 && errno == EINTR) {}
    close(atoi(fd));
    unsetenv(WAIT_FD);
}

// Starts this binary again, with one argument for each line of `args`, and ends this process. Comes back only when that
// failed. The hotkey is gone then.
void nt_renew(const uint8_t *args, size_t len) {
    @autoreleasepool {
        char path[4096];
        uint32_t size = sizeof path;
        if (_NSGetExecutablePath(path, &size) != 0) return;
        NSArray<NSString *> *list = [[[NSString alloc] initWithBytes:args length:len encoding:NSUTF8StringEncoding] componentsSeparatedByString:@"\n"];
        char *argv[list.count + 2];
        argv[0] = path;
        for (NSUInteger i = 0; i < list.count; i++) argv[i + 1] = (char *)list[i].UTF8String;
        argv[list.count + 1] = NULL;
        int ends[2];
        if (pipe(ends) != 0) return;
        fcntl(ends[1], F_SETFD, FD_CLOEXEC);
        char fd[16];
        snprintf(fd, sizeof fd, "%d", ends[0]);
        setenv(WAIT_FD, fd, 1);
        nt_release_hotkey();
        pid_t pid;
        int bad = posix_spawn(&pid, path, NULL, NULL, argv, *_NSGetEnviron());
        unsetenv(WAIT_FD);
        // Closes the pipe, which lets the new process go on.
        if (!bad) _exit(0);
        close(ends[0]);
        close(ends[1]);
    }
}
