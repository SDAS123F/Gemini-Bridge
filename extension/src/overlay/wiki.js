const WIKI_CATEGORIES = [
  { id: "all", label: "全部" },
  { id: "docs", label: "文档与文件" },
  { id: "code", label: "代码与前端" },
  { id: "memory", label: "记忆与续接" },
  { id: "settings", label: "面板与设置" },
];
const WIKI_ITEMS = [
  {
    cat: "docs",
    title: "剪贴板读写（文本 / 截图）",
    desc: "先 Ctrl+C 复制报错或 Win+Shift+S 截屏，直接让 Gemini 读取处理，再把结果写回剪贴板。",
    prompt: "读一下我剪贴板里的内容（如果是截图就看图），帮我定位问题并把可直接使用的结果写回剪贴板",
  },
  {
    cat: "docs",
    title: "读取本地 PDF / Word / Excel / PPT",
    desc: "直接解析电脑任意位置的办公文档，不需要手动上传，整理完可直接写回本地。",
    prompt: "用 machine_parse_doc 读取桌面上的《文档名.docx》，核对并整理后用 machine_write 把修改版存回桌面",
  },
  {
    cat: "docs",
    title: "全机看图与离线 OCR",
    desc: "读取桌面或任意磁盘里的图片，自动压缩体积并附带 Windows 离线 OCR 文本识别。",
    prompt: "用 machine_read_image 查看【填图片路径】，结合画面和 OCR 帮我排查里面的报错或配置",
  },
  {
    cat: "docs",
    title: "磁盘空间分析与安全清理",
    desc: "统计指定磁盘的大目录和大文件；批量删除默认移入回收站，并保护系统目录和凭据目录。",
    prompt: "用 machine_disk_usage 分析一下 D 盘空间占用，列出前 15 个最大的文件夹和大文件，先给清理建议不要直接删除",
  },
  {
    cat: "code",
    title: "批量看代码与原子修改",
    desc: "先用 machine_inspect 一次性摸清项目结构，再用 machine_pipeline 原子改文件并跑语法检查或测试。",
    prompt: "先用 machine_inspect 查看【填项目目录】的结构和相关代码，再用 machine_pipeline 修改功能并跑一遍检查",
  },
  {
    cat: "code",
    title: "内置浏览器可视化操控网页",
    desc: "弹出独立隔离的内置浏览器窗口（保留独立登录态，不碰主 Chrome），按 @e1/@e2 编号批量点击、填表、切标签页并高亮反馈；遇验证码或登录自动暂停交由你手动操作。",
    prompt: "用 browser_open 打开 https://github.com/trending，查看页面上的热门项目并整理前 5 个的简介和链接；需要点进详情页时用 browser_act 操作",
  },
  {
    cat: "code",
    title: "前端页面自动检查（web_audit）",
    desc: "复用本机 Chrome / Edge 检查页面白屏、Console 报错、请求失败、横向溢出和裂图。",
    prompt: "启动当前前端项目并用 web_audit 检查有没有 Console 报错、横向溢出或裂图，有问题修完后复测",
  },
  {
    cat: "code",
    title: "加载本机 Skills（SKILL.md）",
    desc: "读取 ~/.agents/skills 或 ~/.gemini/skills 中的规范文件，按已有工作流执行任务。",
    prompt: "先用 machine_list_skills 看看我本机有哪些可用技能，再按需要加载对应技能执行任务",
  },
  {
    cat: "memory",
    title: "上下文水位与 /compact 检查点",
    desc: "底栏按工具实际返回体积估算当前对话占用（按对话隔离，刷新不丢失）。占用偏高时可保存检查点，新开对话后一键续接。",
    prompt: "请执行 /compact：将当前对话的目标、进展、涉及文件路径和下一步保存为本地检查点",
  },
  {
    cat: "memory",
    title: "存入本地项目记忆库",
    desc: "把项目约定（pin）、关键文件或参考图路径（asset）和避坑记录（pitfall）存进本地 SQLite 记忆库，跨对话可查。",
    prompt: "请整理当前项目的核心约定（kind=pin）、关键文件或参考图路径（kind=asset，填入 refs）和避坑记录（kind=pitfall），调用 machine_memory_save 存入本地记忆库",
  },
  {
    cat: "memory",
    title: "召回或清理本地记忆",
    desc: "新开对话或模型忘记旧约定时召回记忆；有过期条目时可用 machine_memory_manage 查看、删除或按项目清理。",
    prompt: "请调用 machine_memory_recall 检索本项目的置顶约定、参考文件路径和避坑记录；如果有参考图路径请顺手用 machine_read_image 确认",
  },
  {
    cat: "settings",
    title: "自动续挂 @ 与免会话编号",
    desc: "权限设置里可开启「已激活会话每轮自动续挂 @」，避免聊久后忘记挂载工具；也可直接开关「免会话编号（关闭 GB-... 凭证）」，重启后自动保留。",
    prompt: "",
  },
  {
    cat: "settings",
    title: "提示音、桌面弹窗与检查更新",
    desc: "可开启「需要授权时发出提示音」（本机原生发声）和「需要授权时弹出桌面提醒」（浏览器外右下角置顶小窗，不抢焦点）；休眠后隧道超时页内会提示一键刷新；设置底部可点「检查更新」升级增强版。",
    prompt: "",
  },
  {
    cat: "settings",
    title: "权限模式与配对修复",
    desc: "日常改代码可用「审批」或「自动放行（完全放开）」，批量删文件建议切回「审批」；网页确认请在前台手动处理。首次配对或重绑扩展 ID 时，双击安装目录里的「配对与修复.bat」即可。",
    prompt: "",
  },
];

export { WIKI_CATEGORIES, WIKI_ITEMS };
