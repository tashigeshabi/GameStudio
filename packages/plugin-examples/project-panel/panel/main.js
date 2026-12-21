// 页面本身的行为。组件连接自己；这询问了应用对项目的操作。页面无法从其他网站加载脚本。
import { connect } from "/_ohmygame/plugin-ui.js";

const host = await connect();
const project = await host.request("project.info");
document.getElementById("project").textContent = `${project.name} (${project.type})`;
