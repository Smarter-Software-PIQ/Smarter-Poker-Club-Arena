# server/src/services/everyOpponentRecordAlertHasAClass.law.test.ts

Every alert name the opponent record store can raise (`HUD_ALERT_NAMES`) is classified, by name or by its family prefix, by a migration that writes `smarter_private.reliability_alert_classes`, so none of them reaches Production Alerts unclassified.
