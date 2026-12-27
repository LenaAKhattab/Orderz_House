import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { adminOrderFollowUpRequest } from "../../services/api";
import { useTranslation } from "../../i18n/LanguageProvider";
import { getSafeApiErrorMessage } from "../../utils/apiErrorMessage";
import { JodMoneyDisplay } from "../money/JodMoneyDisplay";

const PAGE = 50;

/** Orders that need a staff follow-up. Lists and links only: every action happens in its existing screen. */
export default function OrderFollowUpPanel({ role, onOpenOrder }) {
  const { t } = useTranslation();
  const tf = (key, vars) => t(`ordersAdmin.listPage.followUp.${key}`, vars);
  const isSuperAdmin = role === "super_admin";
  const [query, setQuery] = useState({ kind: "overdue_review", offset: 0, run: 0 });
  const [state, setState] = useState({ counts: null, orders: [], loadedRun: -1, error: "" });
  const loading = state.loadedRun !== query.run;

  useEffect(() => {
    let cancelled = false;
    adminOrderFollowUpRequest({ kind: query.kind, limit: PAGE, offset: query.offset })
      .then((res) => {
        if (cancelled) return;
        const { counts, orders } = res.data;
        setState((s) => ({
          counts,
          orders: query.offset ? [...s.orders, ...orders] : orders,
          loadedRun: query.run,
          error: "",
        }));
      })
      .catch((e) => {
        if (!cancelled) setState((s) => ({ ...s, loadedRun: query.run, error: getSafeApiErrorMessage(e) || " " }));
      });
    return () => {
      cancelled = true;
    };
  }, [query]);

  const load = (kind, offset = 0) => setQuery((q) => ({ kind, offset, run: q.run + 1 }));
  const total = state.counts?.[query.kind] ?? 0;
  const rows = loading && query.offset === 0 ? [] : state.orders;

  const action = (o) => {
    const cls = "btn btn-secondary oh-admin-orders-table__btn";
    if (query.kind === "completed_without_claim" && isSuperAdmin) {
      return (
        <Link className={cls} to="/dashboard/super-admin/financial-claims">
          {tf("openClaims")}
        </Link>
      );
    }
    if (o.client) {
      return (
        <Link className={cls} to={`/dashboard/super-admin/users?userId=${o.client.id}`}>
          {tf("openClient")}
        </Link>
      );
    }
    return (
      <button type="button" className={cls} onClick={() => onOpenOrder(o.id, o.orderStatus)}>
        {tf(query.kind === "overdue_review" ? "openReview" : "openOrder")}
      </button>
    );
  };

  return (
    <div data-testid="order-follow-up">
      <p className="dash-ui-modal__hint">{tf("hint")}</p>
      <div className="smart-orders-toolbar__stats" style={{ marginBlock: 12 }}>
        {Object.entries(state.counts || { [query.kind]: null }).map(([kind, count]) => (
          <button
            key={kind}
            type="button"
            className={`btn btn-secondary ${kind === query.kind ? "nav-link-active" : ""}`.trim()}
            aria-pressed={kind === query.kind}
            data-testid={`follow-up-${kind}`}
            onClick={() => load(kind)}
          >
            {tf(`kinds.${kind}`)}
            {count == null ? "" : ` (${count})`}
          </button>
        ))}
      </div>
      {state.error && !loading ? (
        <p role="alert">
          {tf("loadFailed")} {state.error}{" "}
          <button type="button" className="btn btn-secondary" onClick={() => load(query.kind)}>
            {tf("refresh")}
          </button>
        </p>
      ) : loading && !rows.length ? (
        <p className="od-muted" role="status">
          {t("ordersAdmin.listPage.card.loading")}
        </p>
      ) : !rows.length ? (
        <p className="od-muted">{tf("empty")}</p>
      ) : (
        <>
          <div className="dash-ui-table-wrap oh-admin-orders-table">
            <table className="dash-ui-table w-full border-collapse text-[0.84rem]">
              <thead>
                <tr>
                  {["order", "who", "amount", "age", "action"].map((c) => (
                    <th key={c} className="text-start">
                      {tf(c)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((o) => {
                  const who = o.client || o.freelancer;
                  return (
                    <tr key={o.id} data-testid={`follow-up-row-${o.id}`}>
                      <td>
                        <div dir="auto">{o.title || "—"}</div>
                        <span dir="ltr" className="oh-admin-orders-table__code">
                          #{o.id}
                        </span>
                        {o.isPartner ? (
                          <div>
                            <span className="oh-badge oh-badge--warning">{tf("partner")}</span>
                          </div>
                        ) : null}
                        {o.client ? <div className="oh-admin-orders-table__hint">{tf("bids", { count: o.bids })}</div> : null}
                      </td>
                      <td>
                        {who ? (
                          <>
                            <div className="oh-admin-orders-table__hint">{tf(o.client ? "client" : "freelancer")}</div>
                            {isSuperAdmin ? (
                              <Link to={`/dashboard/super-admin/users?userId=${who.id}`} dir="auto">
                                {who.name || `#${who.id}`}
                              </Link>
                            ) : (
                              <span dir="auto">{who.name || `#${who.id}`}</span>
                            )}
                          </>
                        ) : (
                          "—"
                        )}
                      </td>
                      <td>{o.amount == null ? "—" : <JodMoneyDisplay amount={o.amount} showDisclaimer={false} compact />}</td>
                      <td>{tf("days", { count: o.days })}</td>
                      <td>{o.isPartner ? "—" : action(o)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {rows.length < total ? (
            <button
              type="button"
              className="btn btn-secondary"
              style={{ marginTop: 12 }}
              disabled={loading}
              onClick={() => load(query.kind, rows.length)}
            >
              {tf("more")}
            </button>
          ) : null}
        </>
      )}
    </div>
  );
}
