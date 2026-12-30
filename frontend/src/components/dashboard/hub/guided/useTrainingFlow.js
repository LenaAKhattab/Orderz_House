import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "../../../../i18n/LanguageProvider";
import { refreshTrainingLinkRequest, startTrainingLinkRequest } from "../../../../services/api";
import { getSafeApiErrorMessage } from "../../../../utils/apiErrorMessage.js";
import { isLinkingUnfinished, nextPollDelay, POLL_GIVE_UP_MS } from "./guidedOverviewModel";

const K = "freelancerDashboard.guided";

/** Must run inside the click itself: a tab opened after waiting for the server is blocked as a popup. */
function openWaitingTab(text) {
  const tab = window.open("", "_blank");
  if (!tab) return null;
  try {
    // StudyzHouse must not be able to reach back into this page.
    tab.opener = null;
    tab.document.title = "StudyzHouse";
    tab.document.body.textContent = text;
  } catch {
    // The empty tab is only a placeholder; its text does not matter.
  }
  return tab;
}

/**
 * Linking steps of this page. While StudyzHouse has not answered yet, the state is asked for every few seconds as long
 * as this tab is visible, and at once when the freelancer comes back to it. Nothing runs in any other state.
 */
export function useTrainingFlow(readiness, onReload) {
  const { t } = useTranslation();
  const [starting, setStarting] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [pollError, setPollError] = useState("");
  const [activation, setActivation] = useState({ url: null, blocked: false });
  const [paused, setPaused] = useState(false);
  const { status, candidate } = readiness.training;
  const statusRef = useRef(status);
  const running = useRef(null);
  const failures = useRef(0);
  const unfinished = isLinkingUnfinished(readiness.training);

  useEffect(() => {
    statusRef.current = status;
  }, [status]);

  /** One request at a time. The page is reloaded only when something changed. */
  const sync = useCallback(() => {
    if (!running.current) {
      running.current = (async () => {
        try {
          const data = (await refreshTrainingLinkRequest())?.data;
          failures.current = data?.synced === false ? failures.current + 1 : 0;
          if (data?.trainingStatus !== statusRef.current) await onReload();
          return data?.synced === false ? t("apiErrors.codes.STUDYZHOUSE_UNAVAILABLE") : "";
        } catch (err) {
          failures.current += 1;
          return getSafeApiErrorMessage(err, t(`${K}.linking.error`));
        } finally {
          running.current = null;
        }
      })();
    }
    return running.current;
  }, [onReload, t]);

  const refresh = useCallback(async () => {
    setBusy(true);
    setError("");
    setPollError("");
    setPaused(false);
    const message = await sync();
    // A manual check also picks up new progress, which does not change the status.
    if (!message) await onReload();
    setError(message);
    setBusy(false);
  }, [sync, onReload]);

  useEffect(() => {
    if (!unfinished) return undefined;
    let timer = null;
    let stopped = false;
    const startedAt = Date.now();
    const polling = status === "link_pending" && !paused;
    const visible = () => document.visibilityState === "visible";
    const schedule = () => {
      clearTimeout(timer);
      if (stopped || !polling || !visible()) return;
      timer = setTimeout(check, nextPollDelay(failures.current));
    };
    async function check() {
      clearTimeout(timer);
      if (stopped || !visible()) return;
      if (polling && Date.now() - startedAt > POLL_GIVE_UP_MS) {
        setPaused(true);
        return;
      }
      const message = await sync();
      if (stopped) return;
      // One lost request is not worth a warning; the next one usually answers.
      setPollError(failures.current >= 3 ? message : "");
      schedule();
    }
    const returned = () => {
      if (!visible()) return;
      setPaused(false);
      void check();
    };
    if (!paused) timer = setTimeout(check, 0);
    document.addEventListener("visibilitychange", returned);
    window.addEventListener("focus", returned);
    window.addEventListener("online", returned);
    return () => {
      stopped = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", returned);
      window.removeEventListener("focus", returned);
      window.removeEventListener("online", returned);
    };
  }, [unfinished, status, paused, sync]);

  // The code lives a few minutes; when it runs out the page says so by itself.
  const expiresAt = candidate?.expiresAt;
  useEffect(() => {
    if (!expiresAt) return undefined;
    const timer = setTimeout(() => void sync(), Math.max(1000, new Date(expiresAt).getTime() - Date.now() + 1000));
    return () => clearTimeout(timer);
  }, [expiresAt, sync]);

  /** Opens StudyzHouse in its own tab. If the browser refuses, the page shows a normal link instead. */
  const start = async ({ restart = false } = {}) => {
    const tab = openWaitingTab(t(`${K}.linking.opening`));
    setBusy(true);
    setError("");
    try {
      const url = (await startTrainingLinkRequest({ restart }))?.data?.activationUrl || null;
      if (url && tab && !tab.closed) tab.location.replace(url);
      else tab?.close();
      failures.current = 0;
      setPaused(false);
      setActivation({ url, blocked: Boolean(url) && !tab });
      await onReload();
      setStarting(null);
      return "";
    } catch (err) {
      tab?.close();
      const message = getSafeApiErrorMessage(err, t(`${K}.consent.error`));
      setError(message);
      return message;
    } finally {
      setBusy(false);
    }
  };

  const open = (behavior) => {
    setError("");
    if (behavior.kind === "link_start") setStarting({ restart: behavior.restart });
  };
  const panel = starting ? { kind: "link_start", ...starting } : unfinished ? { kind: "link_code" } : null;

  return {
    panel,
    open,
    close: () => {
      setStarting(null);
      setError("");
    },
    start,
    sync,
    refresh,
    busy,
    error: error || (unfinished ? pollError : ""),
    paused,
    activation,
  };
}
