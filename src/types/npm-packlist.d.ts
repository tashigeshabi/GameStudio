declare module "npm-packlist" {
  /** 阿尔博里斯特节点 npm - packlist的部件读取。 */
  interface PacklistNode {
    path: string;
    target: PacklistNode;
    isLink: boolean;
    isProjectRoot: boolean;
    package: Record<string, unknown>;
    edgesOut: Map<string, { to: PacklistNode; dev: boolean; peer: boolean }>;
  }
  export default function packlist(tree: PacklistNode, options?: { path?: string }): Promise<string[]>;
}
