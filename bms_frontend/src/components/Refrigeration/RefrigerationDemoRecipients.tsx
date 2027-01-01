import { useEffect, useRef, useState } from "react";
import { BmsApi } from "@/api/bms";
import { loadDemoNotificationRecipients, setDemoNotificationRecipient, type DemoNotificationRecipient } from "@/api/refrigeration";
import { BmsButton, BmsCard } from "@/components/UI";
import { keycloak, onSessionLoss } from "@/keycloak";
import type { BmsUserResponse } from "@/types/userManagement";

type Props = { tenantId: string; siteId: string };

export function RefrigerationDemoRecipients({ tenantId, siteId }: Props) {
  const [recipients, setRecipients] = useState<DemoNotificationRecipient[]>([]);
  const [candidates, setCandidates] = useState<BmsUserResponse[]>([]);
  const [selected, setSelected] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [pending, setPending] = useState<string | null>(null);
  const pendingRef = useRef(false);
  const generation = useRef(0);
  const root = keycloak.authenticated && keycloak.hasRealmRole("ROOT_ADMIN");

  useEffect(() => {
    const current = ++generation.current;
    const controller = new AbortController();
    setRecipients([]);
    setCandidates([]);
    setSelected("");
    setError(null);
    setLoading(true);
    pendingRef.current = false;
    setPending(null);
    if (!root) { setLoading(false); return () => controller.abort(); }

    const clear = onSessionLoss(() => {
      generation.current += 1;
      controller.abort();
      setRecipients([]);
      setCandidates([]);
      setSelected("");
      setPending(null);
    });
    void (async () => {
      try {
        const list = await loadDemoNotificationRecipients(tenantId, siteId, controller.signal);
        if (current !== generation.current || controller.signal.aborted) return;
        setRecipients(list);
        const users: BmsUserResponse[] = [];
        let page = 0;
        let totalPages = 1;
        while (page < totalPages) {
          const result = await BmsApi.getBmsUsers(page, 50);
          if (controller.signal.aborted) return;
          users.push(...result.content);
          totalPages = result.totalPages;
          page += 1;
        }
        if (current !== generation.current || controller.signal.aborted) return;
        setCandidates(users.filter(user => user.enabled && user.notificationEnabled &&
          user.sites?.some(site => site.tenantId === tenantId && site.siteId === siteId)));
      } catch (failure) {
        if (current !== generation.current || controller.signal.aborted) return;
        setError("Could not load DEMO test email recipients or site assigned user candidates. Existing recipients can still be revoked if shown.");
      } finally {
        if (current === generation.current && !controller.signal.aborted) setLoading(false);
      }
    })();
    return () => { generation.current += 1; controller.abort(); clear(); };
  }, [tenantId, siteId, root]);

  async function change(userId: string, enabled: boolean) {
    if (pendingRef.current || !root) return;
    const current = generation.current;
    pendingRef.current = true;
    setPending(userId);
    setError(null);
    try {
      await setDemoNotificationRecipient(tenantId, siteId, userId, enabled);
      const list = await loadDemoNotificationRecipients(tenantId, siteId);
      if (current !== generation.current) return;
      setRecipients(list);
      setSelected("");
    } catch (failure) {
      if (current !== generation.current) return;
      const status = typeof failure === "object" && failure !== null && "status" in failure ? failure.status : null;
      setError(status === 401 || status === 403
        ? "You are not authorized to change DEMO test email recipients for this site."
        : status === 400 || status === 404 || status === 409
          ? "The backend rejected this recipient. The user may no longer be eligible for DEMO test email notifications."
          : "Could not update DEMO test email recipients. Please try again.");
    } finally {
      if (current === generation.current) { pendingRef.current = false; setPending(null); }
    }
  }

  if (!root) return null;
  const available = candidates.filter(user => !recipients.some(recipient => recipient.userId === user.id));
  return <BmsCard variant="section" className="space-y-3 p-5 text-slate-200">
    <h2 className="text-lg font-semibold text-white">DEMO test email recipients</h2>
    <p>Authorization here permits DEMO test email notifications for this site. The backend decides whether a selected user is eligible.</p>
    {error && <p role="alert" className="text-rose-300">{error}</p>}
    {loading ? <p>Loading recipients...</p> : <>
      <ul aria-label="Authorized DEMO recipients" className="space-y-2">
        {recipients.map(recipient => {
          const user = candidates.find(candidate => candidate.id === recipient.userId);
          return <li key={recipient.userId} className="flex items-center justify-between gap-3">
            <span>{user?.displayName || user?.username || recipient.userId}</span>
            <BmsButton type="button" size="sm" variant="secondary" disabled={pending !== null}
              onClick={() => void change(recipient.userId, false)}>Revoke</BmsButton>
          </li>;
        })}
      </ul>
      <label htmlFor="demo-recipient-candidate">Site assigned user candidate</label>
      <select id="demo-recipient-candidate" value={selected} disabled={pending !== null}
        onChange={event => setSelected(event.target.value)} className="block w-full rounded bg-slate-800 p-2 text-white">
        <option value="">Select a candidate</option>
        {available.map(user => <option key={user.id} value={user.id}>{user.displayName || user.username}</option>)}
      </select>
      <BmsButton type="button" disabled={!selected || pending !== null} onClick={() => void change(selected, true)}>
        Authorize DEMO test emails
      </BmsButton>
    </>}
  </BmsCard>;
}
