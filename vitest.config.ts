import { stat } from "node:fs/promises";
import { mergeConfig } from "vitest/config";
import { BaseSequencer, type TestSpecification } from "vitest/node";
import baseConfig from "./vite.config.js";

// 默认路径散列与大部分长套房一起留下了一个硬盘。文件大小可以在冷检中找到，并会在所有硬盘上达成一致。
class SizeBalancedSequencer extends BaseSequencer {
  override async shard(
    files: TestSpecification[],
  ): Promise<TestSpecification[]> {
    const { index, count } = this.ctx.config.shard!;
    const sized = await Promise.all(
      files.map(async (file) => ({
        file,
        size: (await stat(file.moduleId)).size,
      })),
    );
    sized.sort(
      (a, b) =>
        b.size - a.size || a.file.moduleId.localeCompare(b.file.moduleId),
    );
    return sized
      .filter((_, i) => i % count === index - 1)
      .map(({ file }) => file);
  }
}

export default mergeConfig(baseConfig, {
  test: { sequence: { sequencer: SizeBalancedSequencer } },
});
