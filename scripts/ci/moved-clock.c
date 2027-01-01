/*
 * THE MOVED CLOCK (2026-12-27). Built and preloaded by scripts/ci/clock-tests.mjs.
 *
 * Every program a test starts reads the time of day CLOCK_MOVED_SECONDS away
 * from the real one. Time still passes at its own speed; the monotonic clock,
 * sleeps, timers and file times stay real.
 *
 * It replaces libfaketime, which did two things to PostgreSQL. Its processes
 * take turns on a lock their parent hands down, and `initdb` waited on it for
 * ever (18 starts of 18). And while a program waits it answers with the REAL
 * time, so the handler of a timer that goes off then saw a deadline hours away
 * and set it again: `lock_timeout` never gave up. A constant distance needs no
 * lock, no state and no exception, so there is none here.
 */
#define _GNU_SOURCE
#include <dlfcn.h>
#include <errno.h>
#include <pthread.h>
#include <semaphore.h>
#include <stdlib.h>
#include <sys/syscall.h>
#include <sys/time.h>
#include <time.h>
#include <unistd.h>

static time_t moved;

__attribute__((constructor)) static void read_distance(void) {
  const char *seconds = getenv("CLOCK_MOVED_SECONDS");
  moved = seconds ? (time_t)atoll(seconds) : 0;
}

static int is_time_of_day(clockid_t clock) {
  return clock == CLOCK_REALTIME || clock == CLOCK_REALTIME_COARSE || clock == CLOCK_TAI;
}

int clock_gettime(clockid_t clock, struct timespec *at) {
  if (syscall(SYS_clock_gettime, clock, at)) return -1;
  if (is_time_of_day(clock)) at->tv_sec += moved;
  return 0;
}

int gettimeofday(struct timeval *restrict at, void *restrict zone) {
  struct timespec now;
  (void)zone;
  if (clock_gettime(CLOCK_REALTIME, &now)) return -1;
  at->tv_sec = now.tv_sec;
  at->tv_usec = now.tv_nsec / 1000;
  return 0;
}

time_t time(time_t *at) {
  struct timespec now;
  if (clock_gettime(CLOCK_REALTIME, &now)) return (time_t)-1;
  if (at) *at = now.tv_sec;
  return now.tv_sec;
}

int timespec_get(struct timespec *at, int base) {
  return base == TIME_UTC && !clock_gettime(CLOCK_REALTIME, at) ? base : 0;
}

/*
 * A wait until a time of day was worked out from the moved clock; the kernel
 * compares it with the real one. A monotonic deadline (seconds since the
 * machine started) is far smaller than any time of day and is left alone.
 */
static struct timespec real_deadline(const struct timespec *until) {
  struct timespec real = *until;
  if (real.tv_sec > 1000000000) real.tv_sec -= moved;
  return real;
}

int clock_nanosleep(clockid_t clock, int flags, const struct timespec *until, struct timespec *left) {
  struct timespec real = flags & TIMER_ABSTIME ? real_deadline(until) : *until;
  return syscall(SYS_clock_nanosleep, clock, flags, &real, left) ? errno : 0;
}

int sem_timedwait(sem_t *restrict sem, const struct timespec *restrict until) {
  static int (*next)(sem_t *, const struct timespec *);
  struct timespec real = real_deadline(until);
  if (!next) next = (int (*)(sem_t *, const struct timespec *))dlsym(RTLD_NEXT, "sem_timedwait");
  return next(sem, &real);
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
