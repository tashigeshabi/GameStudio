

export function pluginPath(id: string): string {
  return id.split("/").map(encodeURIComponent).join("/");
}
