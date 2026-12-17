import { useCallback, useEffect, useState } from "react";
import { supabase } from "./supabase.js";
import ProfileEditor from "./ProfileEditor.jsx";
import DryHopEditor from "./DryHopEditor.jsx";
import { cleanSteps, summariseSteps, validateProfile } from "./profile.js";
import { cleanForProfile, describeDryHop, validateDryHops } from "./dryHops.js";

/** Load the saved profile library. */
export function useSavedProfiles() {
  const [profiles, setProfiles] = useState([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState("");
  const reload = useCallback(async () => {
    const { data, error } = await supabase.from("fermentation_profiles").select("*").order("name");
    if (error) setError(error.message);
    else {
      setProfiles(data || []);
      setError("");
    }
    setLoaded(true);
  }, []);
  useEffect(() => {
    reload();
  }, [reload]);
  return { profiles, loaded, error, reload };
}

/** Save a new profile; returns the saved row or throws. */
export async function saveNewProfile({ name, notes, steps, dry_hops, temp_tolerance }) {
  const { data, error } = await supabase
    .from("fermentation_profiles")
    .insert({ name: name.trim(), notes: notes?.trim() || null, steps: cleanSteps(steps), dry_hops: cleanForProfile(dry_hops), temp_tolerance })
    .select()
    .single();
  if (error) throw new Error(error.message);
  return data;
}

// ---------- Profiles tab ----------

export default function ProfilesView({ profileId, go, onStart }) {
  const { profiles, loaded, error, reload } = useSavedProfiles();

  if (profileId) {
    const existing = profileId === "new" ? null : profiles.find((p) => String(p.id) === profileId);
    if (!loaded) return <p className="centre muted">Loading…</p>;
    if (profileId !== "new" && !existing)
      return (
        <section className="card">
          <p className="muted small">That profile doesn't exist any more.</p>
        </section>
      );
    return (
      <ProfileForm
        key={profileId}
        initial={existing}
        onDone={async () => {
          await reload();
          go("/profiles");
        }}
        onStart={onStart}
      />
    );
  }

  return (
    <>
      <section className="card">
        <h2>Saved profiles</h2>
        {error && <p className="error small">{error}</p>}
        {!loaded ? (
          <p className="muted small">Loading…</p>
        ) : profiles.length === 0 ? (
          <p className="muted small">No saved profiles yet.</p>
        ) : (
          <ul className="profile-list">
            {profiles.map((p) => (
              <li key={p.id} className="profile-item">
                <a
                  href={`/profiles/${p.id}`}
                  className="profile-name"
                  onClick={(e) => {
                    e.preventDefault();
                    go(`/profiles/${p.id}`);
                  }}
                >
                  {p.name}
                </a>
                <div className="small">{summariseSteps(p.steps)}</div>
                {p.dry_hops?.length > 0 && (
                  <ul className="dryhop-summary small muted">
                    {p.dry_hops.map((d) => (
                      <li key={d.id}>🌿 {describeDryHop(d)}</li>
                    ))}
                  </ul>
                )}
                <div className="batch-actions">
                  <button className="primary" onClick={() => onStart(p)}>
                    Start a batch with this
                  </button>
                  <button className="secondary" onClick={() => go(`/profiles/${p.id}`)}>
                    Edit
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
        <div className="batch-actions">
          <button className="secondary" onClick={() => go("/profiles/new")}>
            New profile
          </button>
        </div>
      </section>

      <NotifySettings />
    </>
  );
}

function ProfileForm({ initial, onDone, onStart }) {
  const [name, setName] = useState(initial?.name || "");
  const [notes, setNotes] = useState(initial?.notes || "");
  const [steps, setSteps] = useState(initial?.steps || []);
  const [dryHops, setDryHops] = useState(initial?.dry_hops || []);
  const [tolerance, setTolerance] = useState(String(initial?.temp_tolerance ?? 1));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [armed, setArmed] = useState(false);

  const tolNum = Number(tolerance);
  const tolValid = Number.isFinite(tolNum) && tolNum >= 0.2 && tolNum <= 5;
  const errs = [
    ...(name.trim() ? [] : ["Give the profile a name"]),
    ...(steps.length ? validateProfile(steps) : ["Add at least one step"]),
    ...validateDryHops(dryHops, steps.length),
    ...(tolValid ? [] : ["Tolerance should be 0.2 to 5 °C"]),
  ];

  async function save(e) {
    e.preventDefault();
    if (errs.length) return;
    setBusy(true);
    setError("");
    const row = {
      name: name.trim(),
      notes: notes.trim() || null,
      steps: cleanSteps(steps),
      dry_hops: cleanForProfile(dryHops),
      temp_tolerance: tolNum,
    };
    const { error } = initial
      ? await supabase.from("fermentation_profiles").update(row).eq("id", initial.id)
      : await supabase.from("fermentation_profiles").insert(row);
    setBusy(false);
    if (error) return setError(error.message);
    onDone();
  }

  async function del() {
    const { error } = await supabase.from("fermentation_profiles").delete().eq("id", initial.id);
    if (error) return setError(error.message);
    onDone();
  }

  return (
    <form className="card batch-form" onSubmit={save}>
      <h2>{initial ? "Edit profile" : "New profile"}</h2>
      <label>
        Name
        <input value={name} maxLength={60} onChange={(e) => setName(e.target.value)} placeholder="e.g. US-05 pale ale" />
      </label>
      <label>
        Notes (optional)
        <textarea rows={2} value={notes} maxLength={2000} onChange={(e) => setNotes(e.target.value)} />
      </label>

      <fieldset className="profile-fieldset">
        <legend>Temperature steps</legend>
        <ProfileEditor steps={steps} onChange={setSteps} />
      </fieldset>

      <fieldset className="profile-fieldset">
        <legend>Dry hops</legend>
        <DryHopEditor items={dryHops} onChange={setDryHops} stepCount={steps.length} />
      </fieldset>

      <label>
        Warn when the beer is more than ± this many °C from target
        <input value={tolerance} inputMode="decimal" onChange={(e) => setTolerance(e.target.value)} aria-invalid={!tolValid} />
      </label>

      {errs.length > 0 && (
        <ul className="error small problems">
          {errs.map((x) => (
            <li key={x}>{x}</li>
          ))}
        </ul>
      )}
      {error && <p className="error small">{error}</p>}
      {initial && (
        <p className="muted small">Changes apply to batches you start from now on, not to one already running.</p>
      )}

      <div className="batch-actions">
        <button type="submit" className="primary" disabled={busy || errs.length > 0}>
          {busy ? "Saving…" : "Save profile"}
        </button>
        <button type="button" className="secondary" onClick={onDone}>
          Cancel
        </button>
      </div>
      {initial && (
        <div className="batch-actions">
          <button type="button" className="secondary" onClick={() => onStart(initial)}>
            Start a batch with this
          </button>
          {armed ? (
            <button type="button" className="danger" onClick={del}>
              Tap again to delete
            </button>
          ) : (
            <button
              type="button"
              className="link"
              onClick={() => {
                setArmed(true);
                setTimeout(() => setArmed(false), 4000);
              }}
            >
              Delete profile
            </button>
          )}
        </div>
      )}
    </form>
  );
}

// ---------- Phone reminders via ntfy ----------

const randomTopic = () => {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  return "brewputer-" + Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
};

function NotifySettings() {
  const [topic, setTopic] = useState(undefined); // undefined = loading
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    supabase
      .from("notify_settings")
      .select("ntfy_topic")
      .eq("id", 1)
      .maybeSingle()
      .then(({ data, error }) => {
        if (error) setMsg(error.message);
        setTopic(data?.ntfy_topic || null);
      });
  }, []);

  async function save(t) {
    setBusy(true);
    setMsg("");
    const { error } = await supabase
      .from("notify_settings")
      .upsert({ id: 1, ntfy_topic: t, app_url: `${window.location.origin}/fermenter`, updated_at: new Date().toISOString() });
    setBusy(false);
    if (error) return setMsg(error.message);
    setTopic(t);
  }

  async function test() {
    setBusy(true);
    const { error } = await supabase.rpc("notify_test");
    setBusy(false);
    setMsg(error ? error.message : "Sent. It should pop up on your phone within a few seconds.");
  }

  if (topic === undefined) return null;
  return (
    <section className="card">
      <h2>Phone reminders</h2>
      {!topic ? (
        <>
          <p className="small">
            Dry hop reminders are sent through <strong>ntfy</strong>, a free notification app. Turn them on, then subscribe
            to your private topic in the ntfy app.
          </p>
          <div className="batch-actions">
            <button className="primary" disabled={busy} onClick={() => save(randomTopic())}>
              Turn on reminders
            </button>
          </div>
        </>
      ) : (
        <>
          <ol className="small setup-steps">
            <li>Install the ntfy app (App Store or Google Play).</li>
            <li>
              Tap “+”, and subscribe to this topic (keep it private: anyone with it can see your reminders):
              <code className="topic">{topic}</code>
            </li>
            <li>Send a test to check it arrives.</li>
          </ol>
          <div className="batch-actions">
            <button className="secondary" disabled={busy} onClick={test}>
              Send a test
            </button>
            <button className="secondary" disabled={busy} onClick={() => navigator.clipboard?.writeText(topic).then(() => setMsg("Topic copied."))}>
              Copy topic
            </button>
            <button className="link" disabled={busy} onClick={() => save(null)}>
              Turn off
            </button>
          </div>
        </>
      )}
      {msg && <p className="muted small">{msg}</p>}
    </section>
  );
}
