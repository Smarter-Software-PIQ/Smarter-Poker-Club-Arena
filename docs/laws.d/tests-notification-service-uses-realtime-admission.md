# tests/notification-service-uses-realtime-admission.law.test.ts

NotificationService subscribes to public.notifications through authenticated subscribeRealtime admission and aborts pending admission on unsubscribe so RLS never silently drops events.
