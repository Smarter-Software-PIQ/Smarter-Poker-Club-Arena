/*
 * THE FASTER CLOCK (tournament freeze rehearsal, 2027-01-01).
 *
 * Preloaded into the rehearsal's PostgreSQL and engine, so that both live in the
 * same hour and it passes several times as fast: a watchdog that waits ten
 * minutes waits one, in the program that ships, with no test value in it.
 *
 * CLOCK_FILE names a small file that stage.mjs writes and every process maps, so
 * all of them change pace at the same moment: slow while the engine is working,
 * fast while it waits. It holds which record is in force, then a ring of records:
 *
 *   real     CLOCK_MONOTONIC, in ns, when this pace began
 *   fast     the faster monotonic clock at that moment, in ns
 *   speed    how many seconds pass in one real second
 *   wall     what to add to the faster monotonic clock for the time of day, in ns
 *
 * One machine has one monotonic clock, so the processes agree. A wait ends when
 * the faster clock says so: it is slept in short slices, because the pace may
 * change before it is over. It is a sibling of scripts/ci/moved-clock.c, which moves the
 * hour and leaves the pace.
 */
#define _GNU_SOURCE
#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <poll.h>
#include <pthread.h>
#include <semaphore.h>
#include <signal.h>
#include <stdarg.h>
#include <stdint.h>
#include <stdlib.h>
#include <sys/epoll.h>
#include <sys/mman.h>
#include <sys/select.h>
#include <sys/syscall.h>
#include <sys/time.h>
#include <time.h>
#include <unistd.h>

#define NS 1000000000LL
#define REAL(name) ({ static __typeof__(&name) next; if (!next) next = (__typeof__(&name))dlsym(RTLD_NEXT, #name); next; })

struct pace { int64_t real, fast, speed, wall; };
#define RING 64
struct clock_file { int64_t current; struct pace pace[RING]; };
static const volatile struct clock_file *shared;

__attribute__((constructor)) static void map_the_clock(void) {
  const char *path = getenv("CLOCK_FILE");
  int file = path ? open(path, O_RDONLY | O_CLOEXEC) : -1;
  if (file < 0) return;
  void *map = mmap(NULL, sizeof(struct clock_file), PROT_READ, MAP_SHARED, file, 0);
  close(file);
  if (map != MAP_FAILED) shared = map;
}
static int64_t ns_of(const struct timespec *t) { return t->tv_sec * NS + t->tv_nsec; }
static struct timespec spec_of(int64_t ns) {
  if (ns < 0) ns = 0;
  return (struct timespec){.tv_sec = ns / NS, .tv_nsec = ns % NS};
}
static int64_t real_mono(void) {
  struct timespec now;
  syscall(SYS_clock_gettime, CLOCK_MONOTONIC, &now);
  return ns_of(&now);
}
/*
 * The record in force at a moment already read. A record is written a little
 * before its time comes, and a reader whose moment is earlier takes the one
 * before it, so no change of pace can turn the clock back.
 */
static struct pace pace_at(int64_t real) {
  if (!shared) return (struct pace){.speed = 1};
  int64_t current = __atomic_load_n(&shared->current, __ATOMIC_ACQUIRE);
  for (int back = 0; back < RING / 2 && back < current; back++) {
    struct pace p = *(const struct pace *)&shared->pace[(current - back) % RING];
    if (p.real <= real) return p;
  }
  return *(const struct pace *)&shared->pace[current % RING];
}
static struct pace pace_now(void) { return pace_at(real_mono()); }
static int is_wall(clockid_t c) { return c == CLOCK_REALTIME || c == CLOCK_REALTIME_COARSE || c == CLOCK_TAI; }
static int is_mono(clockid_t c) {
  return c == CLOCK_MONOTONIC || c == CLOCK_MONOTONIC_COARSE || c == CLOCK_MONOTONIC_RAW || c == CLOCK_BOOTTIME;
}
#define SLICE (5 * 1000000LL)
static int64_t fast_mono(void) {
  int64_t real = real_mono();
  struct pace p = pace_at(real);
  return shared ? p.fast + (real - p.real) * p.speed : real;
}
/* The next slice of a wait that ends at `end` on the faster clock; 0 when it is over. */
static int64_t slice(int64_t end) {
  int64_t speed = pace_now().speed, left = end - fast_mono();
  if (left <= 0) return 0;
  left = (left + speed - 1) / speed;
  return left < SLICE || !shared ? left : SLICE;
}
/* The same wait, in calls that take milliseconds. */
#define IN_SLICES(ms, call) ({                                                  \
  int found;                                                                    \
  if ((ms) <= 0 || !shared) { int part = (ms); found = (call); }                \
  else for (int64_t end = fast_mono() + (ms) * 1000000LL, left;;) {             \
    left = slice(end);                                                          \
    int part = (int)((left + 999999) / 1000000);                                \
    found = (call);                                                             \
    if (found || left == 0) break;                                              \
  }                                                                             \
  found; })
/* A deadline on either fast clock, as the kernel's own clock of the same kind. */
static struct timespec real_deadline(const struct timespec *until) {
  struct pace p = pace_now();
  int is_time_of_day = until->tv_sec >= 1000000000;
  struct timespec wall;
  if (!shared) return *until;
  int64_t real = p.real + (ns_of(until) - (is_time_of_day ? p.wall : 0) - p.fast) / p.speed;
  if (!is_time_of_day) return spec_of(real);
  syscall(SYS_clock_gettime, CLOCK_REALTIME, &wall);
  return spec_of(ns_of(&wall) + real - real_mono());
}

int clock_gettime(clockid_t clock, struct timespec *at) {
  if (!shared || !(is_wall(clock) || is_mono(clock))) return syscall(SYS_clock_gettime, clock, at);
  *at = spec_of(fast_mono() + (is_wall(clock) ? pace_now().wall : 0));
  return 0;
}
int gettimeofday(struct timeval *restrict at, void *restrict zone) {
  struct timespec now;
  (void)zone;
  if (clock_gettime(CLOCK_REALTIME, &now)) return -1;
  *at = (struct timeval){.tv_sec = now.tv_sec, .tv_usec = now.tv_nsec / 1000};
  return 0;
}
time_t time(time_t *at) {
  struct timespec now;
  clock_gettime(CLOCK_REALTIME, &now);
  if (at) *at = now.tv_sec;
  return now.tv_sec;
}
int timespec_get(struct timespec *at, int base) {
  return base == TIME_UTC && !clock_gettime(CLOCK_REALTIME, at) ? base : 0;
}

int epoll_wait(int fd, struct epoll_event *ev, int n, int ms) {
  return IN_SLICES(ms, REAL(epoll_wait)(fd, ev, n, part));
}
int epoll_pwait(int fd, struct epoll_event *ev, int n, int ms, const sigset_t *set) {
  return IN_SLICES(ms, REAL(epoll_pwait)(fd, ev, n, part, set));
}
int poll(struct pollfd *fds, nfds_t n, int ms) { return IN_SLICES(ms, REAL(poll)(fds, n, part)); }

static int sleep_until(int64_t end, struct timespec *left) {
  for (int64_t ns; (ns = slice(end)) > 0;) {
    struct timespec part = spec_of(ns);
    if (syscall(SYS_nanosleep, &part, NULL)) {
      if (left) *left = spec_of(end - fast_mono());
      return -1;
    }
  }
  return 0;
}
int nanosleep(const struct timespec *wait, struct timespec *left) {
  return shared ? sleep_until(fast_mono() + ns_of(wait), left) : (int)syscall(SYS_nanosleep, wait, left);
}
int usleep(useconds_t us) {
  struct timespec wait = spec_of(us * 1000LL);
  return nanosleep(&wait, NULL);
}
int select(int n, fd_set *restrict r, fd_set *restrict w, fd_set *restrict e, struct timeval *restrict wait) {
  struct timeval real;
  if (wait) {
    int64_t us = (wait->tv_sec * 1000000LL + wait->tv_usec) / pace_now().speed;
    real = (struct timeval){.tv_sec = us / 1000000, .tv_usec = us % 1000000};
  }
  return REAL(select)(n, r, w, e, wait ? &real : NULL);
}
int clock_nanosleep(clockid_t clock, int flags, const struct timespec *until, struct timespec *left) {
  if (!shared) return syscall(SYS_clock_nanosleep, clock, flags, until, left) ? errno : 0;
  int64_t end = ns_of(until);
  if (!(flags & TIMER_ABSTIME)) end += fast_mono();
  else if (is_wall(clock)) end -= pace_now().wall;
  return sleep_until(end, flags & TIMER_ABSTIME ? NULL : left) ? errno : 0;
}
/*
 * PostgreSQL's lock, statement and deadlock limits. Its alarm handler asks the
 * clock which limits have passed and sets the alarm again for the rest, so an
 * alarm that is early costs nothing and one slice is always soon enough.
 */
int setitimer(__itimer_which_t which, const struct itimerval *restrict wait, struct itimerval *restrict old) {
  struct itimerval real = *wait;
  int64_t us = wait->it_value.tv_sec * 1000000LL + wait->it_value.tv_usec;
  if (shared && which == ITIMER_REAL && us > 0) {
    us = us / pace_now().speed + 1;
    if (us > 4 * SLICE / 1000) us = 4 * SLICE / 1000;
    real.it_value = (struct timeval){.tv_sec = us / 1000000, .tv_usec = us % 1000000};
  }
  return syscall(SYS_setitimer, which, &real, old);
}
/* Those early alarms also interrupt the opening of a file on a container's disk. */
#define RETRIED(name)                                                \
  int name(const char *path, int flags, ...) {                       \
    va_list rest;                                                    \
    va_start(rest, flags);                                           \
    mode_t mode = flags & (O_CREAT | __O_TMPFILE) ? va_arg(rest, mode_t) : 0; \
    va_end(rest);                                                    \
    int file;                                                        \
    while ((file = REAL(name)(path, flags, mode)) < 0 && errno == EINTR) {} \
    return file;                                                     \
  }
RETRIED(open)
RETRIED(open64)

int sem_timedwait(sem_t *restrict sem, const struct timespec *restrict until) {
  struct timespec real = real_deadline(until);
  return REAL(sem_timedwait)(sem, &real);
}
int pthread_cond_timedwait(pthread_cond_t *restrict cond, pthread_mutex_t *restrict mutex,
                           const struct timespec *restrict until) {
  static int (*next)(pthread_cond_t *, pthread_mutex_t *, const struct timespec *);
  struct timespec real = real_deadline(until);
  /* x86_64 keeps two versions of this one; the older would misread the condition. */
  if (!next) next = (int (*)(pthread_cond_t *, pthread_mutex_t *, const struct timespec *))
      dlvsym(RTLD_NEXT, "pthread_cond_timedwait", "GLIBC_2.3.2");
  if (!next) next = (int (*)(pthread_cond_t *, pthread_mutex_t *, const struct timespec *))
      dlsym(RTLD_NEXT, "pthread_cond_timedwait");
  return next(cond, mutex, &real);
}
