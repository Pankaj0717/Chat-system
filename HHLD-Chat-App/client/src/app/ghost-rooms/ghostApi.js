export const apiUrl = process.env.NEXT_PUBLIC_API_URL;

export async function ghostRequest(path, { token, body, signal, method = "GET" } = {}) {
    const response = await fetch(apiUrl + "/ghost-rooms" + path, {
        method,
        signal,
        cache: "no-store",
        headers: {
            ...(body && { "Content-Type": "application/json" }),
            ...(token && { Authorization: "Bearer " + token })
        },
        ...(body && { body: JSON.stringify(body) })
    });
    const data = await response.json();
    if (!response.ok) throw Object.assign(new Error(data.message || "Ghost Rooms request failed"), { status: response.status });
    return data;
}
