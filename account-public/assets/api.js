export async function accountRequest(path, body) {
  const options = body === undefined ? {} : {
    method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify(body),
  };
  const response = await fetch("/api/v1/" + path, {...options, cache: "no-store", signal: AbortSignal.timeout(15000)});
  if (!response.ok) {
    const result = await response.json().catch(() => ({}));
    throw Object.assign(new Error(result.error || "account_request_failed"), {status: response.status});
  }
  return response.json();
}
