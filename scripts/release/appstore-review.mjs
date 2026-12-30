/**
 * App Store review step for one uploaded iOS build. Without SUBMIT=true it only reads and prints the state.
 * With SUBMIT=true: records the company's encryption answer (no non-exempt encryption, same as Info.plist),
 * creates the version if it is new, attaches the build to it and submits it. Release after approval stays automatic.
 * Env: ASC_KEY_P8_B64, ASC_KEY_ID, ASC_ISSUER_ID, VERSION, BUILD, SUBMIT, optional NOTES_AR and NOTES_EN. Run by .github/workflows/ios-review.yml.
 */
import crypto from "node:crypto";

const { ASC_KEY_P8_B64, ASC_KEY_ID, ASC_ISSUER_ID, VERSION, BUILD, SUBMIT, NOTES_AR, NOTES_EN, AGE_ANSWERS_NO } = process.env;
const BUNDLE_ID = "com.orderzhouse.app";
const EDITABLE = ["PREPARE_FOR_SUBMISSION", "DEVELOPER_REJECTED", "REJECTED", "METADATA_REJECTED", "INVALID_BINARY"];

function token() {
  const enc = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const body = `${enc({ alg: "ES256", kid: ASC_KEY_ID, typ: "JWT" })}.${enc({ iss: ASC_ISSUER_ID, iat: now, exp: now + 600, aud: "appstoreconnect-v1" })}`;
  const key = crypto.createPrivateKey(Buffer.from(ASC_KEY_P8_B64, "base64"));
  return `${body}.${crypto.sign("sha256", Buffer.from(body), { key, dsaEncoding: "ieee-p1363" }).toString("base64url")}`;
}
const auth = token();

async function api(method, path, data) {
  const res = await fetch(`https://api.appstoreconnect.apple.com/v1/${path}`, {
    method,
    headers: { Authorization: `Bearer ${auth}`, "Content-Type": "application/json" },
    body: data ? JSON.stringify({ data }) : undefined,
  });
  const text = await res.text();
  const json = text ? JSON.parse(text) : {};
  if (!res.ok) {
    const all = (json.errors || []).flatMap((e) => [e, ...Object.values(e.meta?.associatedErrors || {}).flat()]);
    throw new Error(`${method} ${path.split("?")[0]} ${res.status}\n${all.map((e) => `- ${e.code}: ${e.detail}`).join("\n")}`);
  }
  return json;
}
function need(condition, message) {
  if (!condition) throw new Error(message);
}

const notesFor = (l) => (l.attributes.locale.startsWith("ar") ? NOTES_AR : NOTES_EN);

const app = (await api("GET", `apps?filter[bundleId]=${BUNDLE_ID}`)).data.find((a) => a.attributes.bundleId === BUNDLE_ID);
need(app, "App not found");
const readVersion = async () =>
  (await api("GET", `apps/${app.id}/appStoreVersions?filter[versionString]=${VERSION}&filter[platform]=IOS`)).data[0];
let version = await readVersion();
const build = (await api("GET", `builds?filter[app]=${app.id}&filter[version]=${BUILD}&filter[preReleaseVersion.version]=${VERSION}`)).data[0];
need(build, `Build ${VERSION} (${BUILD}) not found`);
const open = (await api("GET", `reviewSubmissions?filter[app]=${app.id}&filter[platform]=IOS&filter[state]=READY_FOR_REVIEW,WAITING_FOR_REVIEW,IN_REVIEW,UNRESOLVED_ISSUES`)).data;
if (!version && SUBMIT === "true") {
  // Only after the previous version has left review, so a review in progress is never disturbed.
  need(!open.length, "Another submission is still open; the new version was not created");
  need(build.attributes.processingState === "VALID" && !build.attributes.expired, "The build is not ready");
  await api("POST", "appStoreVersions", {
    type: "appStoreVersions",
    attributes: { platform: "IOS", versionString: VERSION, releaseType: "AFTER_APPROVAL" },
    relationships: { app: { data: { type: "apps", id: app.id } } },
  });
  version = await readVersion();
  console.log(`version ${VERSION} created`);
}
need(version, `Version ${VERSION} does not exist; submit creates it`);
const texts = (await api("GET", `appStoreVersions/${version.id}/appStoreVersionLocalizations`)).data;

console.log(`version ${VERSION}: ${version.attributes.appStoreState}, release ${version.attributes.releaseType}`);
console.log(`build ${BUILD}: ${build.attributes.processingState}, expired ${build.attributes.expired}, non-exempt encryption ${build.attributes.usesNonExemptEncryption}`);
console.log(`release notes: ${texts.map((l) => `${l.attributes.locale}=${l.attributes.whatsNew || "MISSING"}`).join(" | ")}`);
// The content answers are declarations of the company. Existing ones are never changed. AGE_ANSWERS_NO names unanswered
// questions that the owner approved answering with "no"; it is used only with SUBMIT.
const answerNo = (AGE_ANSWERS_NO || "").split(",").map((k) => k.trim()).filter(Boolean);
let editableRating = null;
for (const info of (await api("GET", `apps/${app.id}/appInfos`)).data) {
  const rating = (await api("GET", `appInfos/${info.id}/ageRatingDeclaration`)).data;
  if ((info.attributes.state || info.attributes.appStoreState) === "PREPARE_FOR_SUBMISSION") editableRating = rating;
  console.log(`age answers (${info.attributes.state || info.attributes.appStoreState}): ${JSON.stringify(rating.attributes)}`);
}
console.log(`open review submissions: ${open.map((s) => s.attributes.state).join(", ") || "none"}`);

if (SUBMIT === "true") {
  need(EDITABLE.includes(version.attributes.appStoreState), "The version is not editable; nothing submitted");
  need(build.attributes.processingState === "VALID" && !build.attributes.expired, "The build is not ready");
  need(version.attributes.releaseType === "AFTER_APPROVAL", "Release after approval is not automatic");
  need(texts.every((l) => l.attributes.whatsNew || notesFor(l)), "Release notes are missing");
  need(open.every((s) => s.attributes.state === "READY_FOR_REVIEW"), "Another submission is already open");
  need(build.attributes.usesNonExemptEncryption !== true, "The build declares non-exempt encryption");

  const missing = answerNo.filter((k) => editableRating?.attributes[k] === null);
  if (missing.length) {
    await api("PATCH", `ageRatingDeclarations/${editableRating.id}`, {
      type: "ageRatingDeclarations",
      id: editableRating.id,
      attributes: Object.fromEntries(missing.map((k) => [k, false])),
    });
    console.log(`age answers set to no: ${missing.join(", ")}`);
  }
  for (const l of texts) {
    const whatsNew = notesFor(l);
    if (whatsNew) {
      await api("PATCH", `appStoreVersionLocalizations/${l.id}`, { type: "appStoreVersionLocalizations", id: l.id, attributes: { whatsNew } });
    }
  }
  if (build.attributes.usesNonExemptEncryption === null) {
    await api("PATCH", `builds/${build.id}`, { type: "builds", id: build.id, attributes: { usesNonExemptEncryption: false } });
  }
  await api("PATCH", `appStoreVersions/${version.id}/relationships/build`, { type: "builds", id: build.id });
  const submission =
    open[0] ||
    (await api("POST", "reviewSubmissions", {
      type: "reviewSubmissions",
      attributes: { platform: "IOS" },
      relationships: { app: { data: { type: "apps", id: app.id } } },
    })).data;
  const items = (await api("GET", `reviewSubmissions/${submission.id}/items?include=appStoreVersion`)).data;
  const ours = items.filter((i) => i.relationships?.appStoreVersion?.data?.id === version.id);
  need(items.length === ours.length, "The open submission holds something else; nothing submitted");
  if (!ours.length) {
    await api("POST", "reviewSubmissionItems", {
      type: "reviewSubmissionItems",
      relationships: {
        reviewSubmission: { data: { type: "reviewSubmissions", id: submission.id } },
        appStoreVersion: { data: { type: "appStoreVersions", id: version.id } },
      },
    });
  }
  await api("PATCH", `reviewSubmissions/${submission.id}`, { type: "reviewSubmissions", id: submission.id, attributes: { submitted: true } });
  version = await readVersion();
  const after = (await api("GET", `reviewSubmissions/${submission.id}`)).data;
  console.log(`SUBMITTED version ${VERSION}: ${version.attributes.appStoreState}, submission ${after.attributes.state}`);
}
