import type { NibContainerSetting, NibSettingValue } from "../plugins/types";
import type { AppConfig } from "../state/ipc";
import type { ContainerDefinition } from "./types";

function fits(field: NibContainerSetting, value: unknown): value is NibSettingValue {
  switch (field.type) {
    case "toggle":
      return typeof value === "boolean";
    case "number":
      return typeof value === "number";
    case "select":
      return field.options.some((o) => o.value === value);
    case "text":
      return typeof value === "string";
    case "list":
      return Array.isArray(value) && value.every((v) => typeof v === "string");
    case "custom":
      return value !== undefined && value !== null;
  }
}

/** The saved value, or the declared default when it is missing or of the wrong type. */
export function readContainerSetting<T extends NibSettingValue>(
  config: AppConfig,
  definition: ContainerDefinition | undefined,
  key: string,
): T {
  const field = definition?.settings?.find((s) => s.key === key);
  const saved = definition && config.containers?.[definition.kind]?.[key];
  return (!field || fits(field, saved) ? saved : field.default) as T;
}

export function withContainerSetting(
  config: AppConfig,
  kind: string,
  key: string,
  value: NibSettingValue | undefined,
): AppConfig {
  const next = { ...config.containers?.[kind] };
  if (value === undefined) delete next[key];
  else next[key] = value;
  return { ...config, containers: { ...config.containers, [kind]: next } };
}
