const API_BASE = import.meta.env.VITE_API_BASE || "";

export function apiUrl(path) {
  return API_BASE ? `${API_BASE}${path}` : path;
}

export async function apiRequest(path, { method = "GET", body, token, headers = {} } = {}) {
  const mergedHeaders = {
    ...(body ? { "Content-Type": "application/json" } : {}),
    ...headers,
  };

  if (token) {
    mergedHeaders.Authorization = `Bearer ${token}`;
  }

  const response = await fetch(apiUrl(path), {
    method,
    headers: mergedHeaders,
    body: body ? JSON.stringify(body) : undefined,
  });

  const contentType = response.headers.get("content-type") || "";
  const isJson = contentType.includes("application/json");
  const payload = isJson ? await response.json() : await response.text();

  if (!response.ok) {
    const detail = isJson
      ? Array.isArray(payload?.detail)
        ? payload.detail[0]?.msg || `HTTP ${response.status}`
        : payload?.detail || `HTTP ${response.status}`
      : `HTTP ${response.status}`;
    throw new Error(detail);
  }

  return payload;
}

export async function loginRequest(email, password) {
  const params = new URLSearchParams();
  params.append("username", email);
  params.append("password", password);

  const response = await fetch(apiUrl("/auth/login"), {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: params.toString(),
  });

  const payload = await response.json();
  if (!response.ok) {
    throw new Error(payload?.detail || "Invalid credentials");
  }

  return payload;
}
