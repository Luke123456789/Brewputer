import { useEffect, useRef, useState } from "react";
import { supabase } from "./supabase.js";
import { TastingCard, TastingFields, TastingSummary, cleanTasting, emptyTasting } from "./Tasting.jsx";
import { hasRatings } from "./tasting.js";

const when = new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
const KINDS = { general: "Note", tasting: "Tasting", end: "Closing note" };

/** Notes on a batch: add any time (tasting notes weeks later included). */
export default function Notes({ batch, style, refreshKey }) {
  const [notes, setNotes] = useState([]);
  const [kind, setKind] = useState(batch.ended_at ? "tasting" : "general");
  const [body, setBody] = useState("");
  const [tasting, setTasting] = useState(emptyTasting);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [justSaved, setJustSaved] = useState(null); // id of the note just added: scroll to it and highlight it
  const listRef = useRef(null);

  const load = () =>
    supabase
      .from("batch_notes")
      .select("*")
      .eq("batch_id", batch.id)
      .order("created_at", { ascending: true })
      .then(({ data, error }) => (error ? setError(error.message) : setNotes(data || [])));

  useEffect(() => {
    load();
    setKind(batch.ended_at ? "tasting" : "general");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [batch.id, batch.ended_at, refreshKey]);

  const t = kind === "tasting" ? cleanTasting(tasting) : null;
  const canSave = body.trim() || (t && hasRatings(t));

  async function add(e) {
    e.preventDefault();
    if (!canSave) return;
    setBusy(true);
    const row = { batch_id: batch.id, kind, body: body.trim() };
    if (t && hasRatings(t)) row.tasting = t;
    const { data, error } = await supabase.from("batch_notes").insert(row).select("id").single();
    setBusy(false);
    if (error) return setError(error.message);
    setBody("");
    setTasting(emptyTasting());
    setError("");
    // Close the long tasting form and take you to what you just saved
    if (kind === "tasting") setKind("general");
    setJustSaved(data?.id ?? null);
    await load();
  }

  useEffect(() => {
    if (!justSaved) return;
    const el = listRef.current?.querySelector(`[data-note="${justSaved}"]`);
    if (el) el.scrollIntoView({ behavior: "smooth", block: "start" });
    const t = setTimeout(() => setJustSaved(null), 4000);
    return () => clearTimeout(t);
  }, [justSaved, notes]);

  async function remove(id) {
    const { error } = await supabase.from("batch_notes").delete().eq("id", id);
    if (error) return setError(error.message);
    load();
  }

  return (
    <>
      <TastingCard notes={notes} style={style} />
      <section className="card">
        <h2>Notes</h2>
        {error && <p className="error small">{error}</p>}
        {notes.length === 0 && <p className="muted small">No notes yet.</p>}
        <ul className="notes" ref={listRef}>
          {notes.map((nt) => (
            <li key={nt.id} data-note={nt.id} className={`note note-${nt.kind} ${nt.id === justSaved ? "note-new" : ""}`}>
              {nt.id === justSaved && (
                <p className="note-saved" role="status">
                  ✓ Saved
                </p>
              )}
              <div className="note-head small">
                <span className="note-kind">{KINDS[nt.kind] || "Note"}</span>
                <span className="muted">{when.format(new Date(nt.created_at))}</span>
                <DeleteLink onConfirm={() => remove(nt.id)} />
              </div>
              {nt.tasting && <TastingSummary tasting={nt.tasting} style={style} />}
              {nt.body && <p className="note-body">{nt.body}</p>}
            </li>
          ))}
        </ul>
        <form className="note-form" onSubmit={add}>
          <div className="note-kinds" role="radiogroup" aria-label="Note type">
            {["general", "tasting"].map((k) => (
              <button
                type="button"
                key={k}
                role="radio"
                aria-checked={kind === k}
                className={kind === k ? "chip chip-on" : "chip"}
                onClick={() => setKind(k)}
              >
                {KINDS[k]}
              </button>
            ))}
          </div>
          {kind === "tasting" && <TastingFields value={tasting} onChange={setTasting} style={style} />}
          <textarea
            rows={3}
            value={body}
            maxLength={5000}
            onChange={(e) => setBody(e.target.value)}
            placeholder={kind === "tasting" ? "Anything else? (optional)" : "Dry hopped, gravity sample, anything worth remembering…"}
            aria-label="Note"
          />
          <button type="submit" className="primary" disabled={busy || !canSave}>
            {busy ? "Saving…" : kind === "tasting" ? "Save tasting" : "Add note"}
          </button>
        </form>
      </section>
    </>
  );
}

function DeleteLink({ onConfirm }) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const t = setTimeout(() => setArmed(false), 4000);
    return () => clearTimeout(t);
  }, [armed]);
  return (
    <button type="button" className="link note-del" onClick={() => (armed ? onConfirm() : setArmed(true))}>
      {armed ? "Tap to delete" : "Delete"}
    </button>
  );
}
