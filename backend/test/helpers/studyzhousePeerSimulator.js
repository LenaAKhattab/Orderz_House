/**
 * StudyzHouse simulator for isolated tests: a real HTTP server that checks every signature and nonce.
 * It proves our side of the protocol only. It is not StudyzHouse and is never evidence of joint acceptance.
 */
const crypto = require("node:crypto");
const http = require("node:http");
const { SCHEMAS, PATHS, matches, signRequest, verifySignature } = require("../../src/utils/studyzhouseContract");

async function startPeer({ requestSecret, eventSecret, eventKeyId, courseId }) {
  const links = new Map();
  const nonces = new Set();
  // The contract allows only https pages, so the browser address is separate from the API address.
  const peer = { links, received: [], failNext: [], dropNext: 0, browserOrigin: "https://studyzhouse.example" };
  const fail = (status, code) => ({ status, body: { success: false, error: { code, message: "Refused." } } });
  const ok = (data, status = 200) => ({ status, body: { success: true, data } });
  const linkState = (l) => ({
    schemaVersion: 1, linkId: l.linkId, orderzSubjectId: l.orderzSubjectId, courseId: l.courseId, policyVersion: l.policyVersion,
    grantId: l.grantId, linkStatus: l.linkStatus, studentId: l.studentId, enrollmentId: l.enrollmentId,
    candidateId: l.candidateId, confirmationExpiresAt: l.confirmationExpiresAt, confirmationOperationId: l.operationId,
    continueUrl: l.linkStatus === "ACTIVE" ? `${peer.browserOrigin}/learn/${l.courseId}` : null,
  });

  function route(method, path, body) {
    if (method === "POST" && path === PATHS.grants) {
      if (!matches(SCHEMAS.grantRequest, body)) return fail(422, "VALIDATION_ERROR");
      const known = links.get(body.linkId);
      if (known?.linkStatus === "ACTIVE") return fail(409, "LINK_ALREADY_ACTIVE");
      const link = {
        ...known, linkId: body.linkId, orderzSubjectId: body.orderzSubjectId, courseId: body.courseId, policyVersion: body.policyVersion,
        grantId: body.grantId, linkStatus: "PENDING", studentId: null, enrollmentId: null, candidateId: null,
        confirmationExpiresAt: null, operationId: null, code: null, attempts: 0, revision: 0,
      };
      links.set(body.linkId, link);
      return ok({
        schemaVersion: 1, linkId: link.linkId, orderzSubjectId: link.orderzSubjectId, courseId: link.courseId,
        policyVersion: link.policyVersion, grantId: link.grantId, linkStatus: "PENDING", grantStatus: "ISSUED",
        activationUrl: peer.activationUrl || `${peer.browserOrigin}/integrations/orderzhouse#token=OZG-${crypto.randomBytes(32).toString("hex")}`,
        expiresAt: body.expiresAt, activationExpiresAt: new Date(Date.now() + 30 * 60_000).toISOString(),
      }, 201);
    }
    const [, linkId, action] = /\/links\/([^/]+)(?:\/(confirm|revoke))?$/.exec(path) || [];
    const link = links.get(linkId || path.split("/").at(-2));
    if (!link) return fail(404, "LINK_NOT_FOUND");
    if (path.includes("/qualifications/")) return link.snapshot ? ok(link.snapshot) : fail(404, "QUALIFICATION_NOT_FOUND");
    if (!action) return ok(linkState(link));
    if (action === "revoke") {
      if (!matches(SCHEMAS.revokeRequest, body)) return fail(422, "VALIDATION_ERROR");
      peer.end(linkId);
      return ok(linkState(link));
    }
    if (!matches(SCHEMAS.confirmRequest, body)) return fail(422, "VALIDATION_ERROR");
    if (link.operationId === body.operationId) return ok(linkState(link));
    if (link.linkStatus !== "AWAITING_OH_CONFIRMATION" || link.candidateId !== body.candidateId || link.attempts >= 5) {
      return fail(409, "CANDIDATE_EXPIRED");
    }
    if (link.code !== body.confirmationCode || link.studentId !== body.studentId) {
      link.attempts += 1;
      return fail(422, "CONFIRMATION_INVALID");
    }
    Object.assign(link, {
      linkStatus: "ACTIVE", operationId: body.operationId, enrollmentId: `enr_${link.studentId}`, candidateId: null,
      confirmationExpiresAt: null, code: null,
    });
    peer.setState(linkId);
    return ok(linkState(link));
  }

  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const rawBody = Buffer.concat(chunks);
    const nonce = req.headers["x-integration-nonce"];
    const parts = { method: req.method, path: req.url, timestamp: req.headers["x-integration-timestamp"], nonce, rawBody };
    let answer;
    if (!verifySignature(requestSecret, parts, req.headers["x-integration-signature"] || "")) answer = fail(401, "INVALID_SIGNATURE");
    else if (nonces.has(nonce)) answer = fail(401, "REPLAYED_REQUEST");
    else {
      nonces.add(nonce);
      const body = rawBody.length ? JSON.parse(rawBody) : undefined;
      peer.received.push({ method: req.method, path: req.url, body, idempotencyKey: req.headers["idempotency-key"] });
      const planned = peer.failNext.shift();
      answer = planned ? fail(...planned) : route(req.method, req.url, body);
      // Done here, but the answer never arrives.
      if (!planned && peer.dropNext > 0) {
        peer.dropNext -= 1;
        return req.socket.destroy();
      }
    }
    res.writeHead(answer.status, { "Content-Type": "application/json" });
    return res.end(JSON.stringify(answer.body));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  peer.origin = `http://127.0.0.1:${server.address().port}`;

  /** The student signs in there and agrees. Returns the code shown on that screen. */
  peer.agree = (linkId, studentId = `stu_${crypto.randomBytes(6).toString("hex")}`) => {
    const code = crypto.randomBytes(5).toString("hex").toUpperCase();
    Object.assign(links.get(linkId), {
      linkStatus: "AWAITING_OH_CONFIRMATION", studentId, candidateId: crypto.randomUUID(), code, attempts: 0,
      confirmationExpiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
    });
    return code;
  };
  /** Next full state of the learner, as StudyzHouse would publish it. */
  peer.setState = (linkId, patch = {}) => {
    const link = links.get(linkId);
    link.revision += 1;
    link.snapshot = {
      schemaVersion: 1, linkId, orderzSubjectId: link.orderzSubjectId, courseId, policyVersion: link.policyVersion,
      studentId: link.studentId, enrollmentId: link.enrollmentId, enrollmentStatus: "ACTIVE", requiredLessons: 12,
      completedRequiredLessons: 0, requiredTasks: 3, passedRequiredTasks: 0, finalAssessmentStatus: "LOCKED",
      qualificationStatus: "NOT_STARTED", evidenceType: "NONE", qualifiedAt: null, eventId: crypto.randomUUID(),
      revision: link.revision, updatedAt: new Date().toISOString(), ...patch,
    };
    return link.snapshot;
  };
  peer.end = (linkId) => {
    const link = links.get(linkId);
    if (link.linkStatus === "ACTIVE") peer.setState(linkId, { ...peer.REVOKED });
    Object.assign(link, { linkStatus: "ENDED", candidateId: null, confirmationExpiresAt: null, code: null });
  };
  /** Sends a signed event to OrderzHouse. */
  peer.post = async (target, body, { secret = eventSecret, nonce = crypto.randomUUID(), skew = 0, sentBody, suffix = "" } = {}) => {
    const rawBody = JSON.stringify(body);
    const timestamp = String(Math.floor(Date.now() / 1000) + skew);
    const res = await fetch(`${target}${PATHS.events}${suffix}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": body.eventId,
        "X-Integration-Key": eventKeyId,
        "X-Integration-Timestamp": timestamp,
        "X-Integration-Nonce": nonce,
        "X-Integration-Signature": signRequest(secret, { method: "POST", path: PATHS.events, timestamp, nonce, rawBody }),
      },
      body: sentBody || rawBody,
    });
    return [res.status, await res.json()];
  };
  peer.close = () => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  };
  const finished = { completedRequiredLessons: 12, passedRequiredTasks: 3, finalAssessmentStatus: "PASSED", evidenceType: "REAL_AUTOMATIC" };
  peer.QUALIFIED = { ...finished, enrollmentStatus: "COMPLETED", qualificationStatus: "QUALIFIED", qualifiedAt: "2026-12-20T10:00:00.000Z" };
  peer.REVOKED = { ...finished, enrollmentStatus: "REVOKED", qualificationStatus: "REVOKED", qualifiedAt: null };
  return peer;
}

module.exports = { startPeer };
