// app/return-ui.js

const STATUS_LABELS = {
  confirmed: "Confirmed",
  blocked: "Blocked",
  conditional: "Conditional",
};

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function parseReturnPreset(searchString) {
  if (typeof searchString !== "string") return { kind: "invalid" };

  const search = searchString.startsWith("?")
    ? searchString.slice(1)
    : searchString;

  if (search === "") return { kind: "none" };
  if (/%(?![0-9a-f]{2})/i.test(search)) return { kind: "invalid" };

  const params = new URLSearchParams(search);
  const entries = [...params.entries()];

  if (
    entries.length !== 2 ||
    params.getAll("preset").length !== 1 ||
    params.getAll("v").length !== 1 ||
    params.get("preset") !== "return-demo" ||
    params.get("v") !== "1"
  ) {
    return { kind: "invalid" };
  }

  return { kind: "demo" };
}

function formatTime(timestamp, fixture) {
  if (!Number.isFinite(timestamp)) return "";

  const timeZone = fixture?.timeZone || "UTC";
  return new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZoneName: "short",
  }).format(new Date(timestamp));
}

function getPointName(fixture, pointId) {
  const point = fixture?.points?.find((item) => item.id === pointId);
  return point?.name ?? pointId ?? "";
}

function collectFacts(fixture) {
  const facts = [];
  const visitLegs = (legs) => {
    if (!Array.isArray(legs)) return;
    for (const leg of legs) {
      if (Array.isArray(leg?.facts)) facts.push(...leg.facts);
    }
  };

  visitLegs(fixture?.outbound);
  visitLegs(fixture?.plannedReturn);

  if (fixture?.switchPlans && typeof fixture.switchPlans === "object") {
    for (const plans of Object.values(fixture.switchPlans)) {
      if (!Array.isArray(plans)) continue;
      for (const route of plans) visitLegs(route);
    }
  }

  return facts;
}

function displayLabel(label) {
  return label === "documented"
    ? "Documented"
    : label === "assumption"
      ? "Assumption"
      : "Unknown";
}

function isDemonstration(fixture) {
  const markers = [
    fixture?.label,
    fixture?.name,
    fixture?.title,
    fixture?.presetLabel,
  ];

  return fixture?.isDemo === true ||
    fixture?.demo === true ||
    markers.some((value) =>
      typeof value === "string" &&
      value.toLowerCase().includes("demonstration venue"),
    ) ||
    collectFacts(fixture).some((fact) =>
      typeof fact?.sourceUrl === "string" &&
      fact.sourceUrl.toLowerCase().startsWith("demo:"),
    );
}

function renderFacts(fixture) {
  const facts = collectFacts(fixture);
  if (facts.length === 0) return "";

  const items = facts.map((fact) => {
    const label = displayLabel(fact?.label);
    const value = fact?.value === undefined
      ? ""
      : `: ${escapeHtml(fact.value)}`;
    const documentation = fact?.label === "documented"
      ? [
          fact.sourceUrl ? `Source: ${escapeHtml(fact.sourceUrl)}` : "",
          fact.checkedAt ? `Checked: ${escapeHtml(fact.checkedAt)}` : "",
        ].filter(Boolean).join(". ")
      : "";
    const suffix = documentation ? ` — ${documentation}` : "";

    return `<li><strong>${label}</strong>${value}${suffix}</li>`;
  });

  return `<section aria-labelledby="return-facts-heading">
    <h3 id="return-facts-heading">Fact labels</h3>
    <ul>${items.join("")}</ul>
  </section>`;
}

function renderReasons(reasons) {
  if (!Array.isArray(reasons) || reasons.length === 0) return "";
  return `<ul class="return-reasons">${reasons
    .map((reason) => `<li>${escapeHtml(reason)}</li>`)
    .join("")}</ul>`;
}

export function renderReturnSection(result, fixture) {
  const outboundStatus = STATUS_LABELS[result?.outbound?.status] ?? "Unknown";
  const returnStatus = STATUS_LABELS[result?.plannedReturn?.status] ?? "Unknown";
  const point = result?.lastSwitchPoint ?? {};
  const pointName = getPointName(fixture, point.pointId);
  const time = formatTime(point.arrivalAt, fixture);

  let switchCopy;
  if (point.status === "confirmed" && point.pointId != null) {
    switchCopy = `<p>${escapeHtml(
      `Last confirmed place to change plans: ${pointName}, at ${time}.`,
    )}</p>`;
  } else if (point.status === "conditional" && point.pointId != null) {
    switchCopy = `<p>${escapeHtml(
      `A possible place to change plans: ${pointName}, at ${time}. Check the details before relying on it.`,
    )}</p>`;
  } else {
    switchCopy = "<p>We cannot identify a place to change plans from these details.</p>";
  }

  const laterUncertainty = point.status === "confirmed" &&
      point.laterPointUncertain
    ? "<p>A later place may work, but we do not have enough information to confirm it.</p>"
    : "";

  const demoLabel = isDemonstration(fixture)
    ? '<p class="return-demo-label">Demonstration venue — fictional</p>'
    : "";

  return `<section class="return-section" aria-labelledby="return-heading">
    <h2 id="return-heading">Can I get home?</h2>
    <p>Check the trip out, the trip back, and where you can still change plans.</p>
    ${demoLabel}
    <h3>Your round trip</h3>
    <p>Trip out: <strong>${outboundStatus}</strong></p>
    <p>Trip back: <strong>${returnStatus}</strong></p>
    ${switchCopy}
    ${laterUncertainty}
    ${renderReasons(point.reasons)}
    <p>Based on the routes and times entered. This is not live venue status.</p>
    ${renderFacts(fixture)}
  </section>`;
}

function toIsoUtc(timestamp) {
  return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : null;
}

export function returnExportFields(result, fixture) {
  const point = result?.lastSwitchPoint ?? {};
  const facts = collectFacts(fixture).map((fact) => ({
    label: displayLabel(fact?.label),
    value: fact?.value ?? null,
    sourceUrl: fact?.label === "documented" ? fact.sourceUrl ?? null : null,
    checkedAt: fact?.label === "documented" ? fact.checkedAt ?? null : null,
  }));

  return {
    tripOutStatus: result?.outbound?.status ?? "unknown",
    tripBackStatus: result?.plannedReturn?.status ?? "unknown",
    switchPointStatus: point.status ?? "none",
    switchPointId: point.pointId ?? null,
    switchPointName: point.pointId == null
      ? null
      : getPointName(fixture, point.pointId),
    arrivalAt: toIsoUtc(point.arrivalAt),
    reasons: Array.isArray(result?.reasons) ? [...result.reasons] : [],
    switchPointReasons: Array.isArray(point.reasons) ? [...point.reasons] : [],
    laterPointUncertain: Boolean(point.laterPointUncertain),
    factLabels: [...new Set(facts.map((fact) => fact.label))],
    facts,
  };
}
