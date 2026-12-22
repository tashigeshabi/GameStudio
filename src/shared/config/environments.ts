import config from "@config/environments.json" with { type: "json" };

/** 开发环境配置 */
export interface EnvironmentConfig {
  id: string;
  /** 由渲染端按当前界面语言解析。 */
  labelKey: string;
  icon: string;
  enabled: boolean;
  order: number;
}

/** 获取已启用的开发环境 */
export function getEnvironments(): EnvironmentConfig[] {
  return config.environments
    .filter((item) => item.enabled)
    .sort((a, b) => a.order - b.order);
}

/** 获取默认开发环境 */
export function getDefaultEnvironment() {
  const environments = getEnvironments();

  return (
    environments.find((item) => item.id === config.default) ?? environments[0]
  );
}
