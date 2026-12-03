# 子规格 02：多端 Driver Adapter 统一接口

> 上游依据：[v1_architecture_blueprint.md](./00-v1-architecture-blueprint.md)、[spec_01_data_contracts.md](./01-data-contracts.md)
> 范围：Tester-Bot 和 Reproducer 怎么"操作"被测系统。V1.0 实现 `web-playwright`、`h5-playwright`、`api-critic` 三个驱动，并预留 `mobile-app` 的接口签名。

---

## 0. 职责边界

```mermaid
flowchart LR
    PA["人格 Agent<br/>(决定下一步做什么)"] -->|"语义动作"| DR["Driver<br/>(怎么做 + 看到什么 + 留证据)"]
    DR -->|"Observation"| PA
    DR --> EV["证据产物<br/>(trace / 录屏 / HAR / 截图)"]
    RP["Reproducer<br/>(无人格、按步骤重放)"] -->|"Step 序列"| DR
    DR -->|"导出"| RS["确定性回归脚本"]
```

- **人格 Agent 只做决策**：看 Observation，决定下一个语义动作，比如"点击提交订单按钮"。它不知道 CSS 选择器，也不碰 Playwright API。
- **Driver 负责执行和留证据**：把语义动作落到具体元素上执行，返回结果，并自动记录所有证据。
- **同一个 Driver 同时服务三种调用方**：人格探索（AI 决策）、Reproducer 复现（按步骤重放）、回归脚本（零 Token 执行）。这样能保证三者看到的是同一套行为，不会出现"探索时能复现、回归时跑不通"。

---

## 1. 核心接口（TypeScript）

```ts
type DriverKind = "web-playwright" | "h5-playwright" | "api-critic" | "mobile-app";

interface Driver {
  readonly kind: DriverKind;
  capabilities(): DriverCapabilities;

  /** 建立会话：启动浏览器上下文 / API 客户端，注入登录态，开始录制证据 */
  open(spec: SessionSpec): Promise<SessionHandle>;

  /** 获取当前可观察状态，供人格 Agent 决策 */
  observe(h: SessionHandle, opts?: ObserveOptions): Promise<Observation>;

  /** 执行一个语义动作，返回结果与本步证据 */
  act(h: SessionHandle, action: Action): Promise<ActionResult>;

  /** 按记录的步骤确定性重放（Reproducer 使用），优先用已解析的定位器 */
  replay(h: SessionHandle, steps: Step[], opts: ReplayOptions): Promise<ReplayResult>;

  /** 把一段已验证通过的步骤导出为零 Token 回归脚本 */
  exportScript(steps: Step[], meta: ScriptMeta): RegressionScript;

  /** 结束会话：停止录制，落盘所有证据，返回产物清单 */
  close(h: SessionHandle): Promise<SessionArtifacts>;
}
```

### 能力声明

```ts
interface DriverCapabilities {
  visual: boolean;              // 是否有截图/录屏（api-critic 为 false）
  multiRole: boolean;           // 是否支持同一会话内多角色接力
  networkThrottle: boolean;
  cpuThrottle: boolean;
  deviceEmulation: boolean;
  touch: boolean;
  clockControl: boolean;        // 是否能冻结/快进时间
  actions: ActionType[];        // 支持的动作集合
}
```

Orchestrator 根据能力声明给人格分配目标端。例如"急性子手机用户"需要 `touch + networkThrottle`，就只会被派到 `h5-playwright`。

---

## 2. 会话与登录态

```ts
interface SessionSpec {
  runId: string;
  round: number;
  targetId: string;               // 对应 ai-qa.yaml 中的 targets[].id
  baseUrl: string;
  roles: RoleSession[];           // 一个或多个角色（多角色接力时 > 1）
  perturbation?: Perturbation;    // 环境扰动，见第 5 节
  egressAllowlist: string[];      // 允许访问的主机，默认只有沙箱内服务
  seed: number;                   // 随机种子，用于复现
  frozenClock?: string;           // 可选：冻结时间到某时刻
}

interface RoleSession {
  role: string;                   // 对应 ai-qa.yaml 中的 accounts[].role
  auth: AuthStrategy;
}

type AuthStrategy =
  | { type: "storage_state"; file: string }  // 默认：注入预登录状态
  | { type: "ui_login" }                     // 让人格自己走登录页
  | { type: "token"; header: string; envVar: string } // API 驱动
  | { type: "anonymous" };
```

### 登录策略（推荐做法）

- **默认使用预登录注入**：沙箱启动后，Orchestrator 先用 `ai-qa.yaml` 里的账号走一次登录（UI 或 API），把每个角色的登录态保存成 `storageState`。之后所有人格直接带着登录态进入，**不在每次探索中浪费步数和 Token 反复登录**，也避免验证码、账号锁定等问题。
- **登录本身由一个专门任务来测**：每次 run 固定派一个人格（默认"新手"）用 `ui_login` 测登录、注册、找回密码流程。
- 登录态失效（比如中途被踢下线）时，Driver 返回 `env_error/auth_expired`，Orchestrator 自动重新生成登录态，不算产品缺陷，除非同一操作稳定导致掉线。

### 多角色接力

同一个 `SessionHandle` 内，每个角色对应一个独立的浏览器上下文（Cookie、存储互不干扰）。动作上加 `role` 字段切换执行者：

```jsonc
[
  { "role": "customer", "action": "click", "target": "提交报销单按钮" },
  { "role": "approver", "action": "navigate", "target": "/approvals" },
  { "role": "approver", "action": "click", "target": "第一条待审批记录的通过按钮" },
  { "role": "customer", "action": "assert", "target": "报销单状态显示已通过" }
]
```

录屏按角色分别录制，报告站中并排同步播放。

---

## 3. 动作模型

### 公共动作集

| 动作 | 参数 | 说明 |
| :--- | :--- | :--- |
| `navigate` | `target`（路径或语义，如"订单列表"） | 支持直接路径和"通过界面找到入口"两种 |
| `click` / `tap` | `target` | `tap` 只在 `touch` 能力下可用 |
| `type` | `target`, `value`, `mode: replace \| append \| paste` | `paste` 用于模拟粘贴带空格、换行的内容 |
| `select` | `target`, `value` | 下拉、单选、多选 |
| `scroll` / `swipe` | `direction`, `amount` | |
| `wait` | `ms` 或 `until` | 用于"急性子"之外的人格等待加载 |
| `back` / `reload` | — | 模拟用户返回、刷新 |
| `upload` | `target`, `fixture` | 文件来自 `ai-qa.yaml` 声明的测试文件 |
| `api_call` | `method`, `path`, `body`, `as_role` | API 驱动专用 |
| `assert` | `target`（语义断言） | 人格主动确认结果；回归脚本中转为硬断言 |
| `probe` | `name` | 执行 `data_probes` 中声明的只读查询，见第 7 节 |

### 双定位器（确定性复现的关键）

人格只给语义描述，Driver 解析一次之后**同时记录语义描述和解析结果**：

```jsonc
{
  "action": "click",
  "target": "提交订单按钮",
  "resolved": {
    "strategy": "role",                // testid | role | text | css | coordinates
    "locator": "getByRole('button', { name: '提交订单' })",
    "confidence": 0.93,
    "resolved_by": "ai"                // ai | cache
  }
}
```

**定位优先级**：先用 `data-testid` → 再用无障碍角色加名称 → 再用可见文本 → 以上都失败才用视觉模型（Midscene）定位。前三种不消耗 Token，并会缓存到项目的锚点词表里。

**重放规则**：
1. 先用 `resolved.locator` 精确执行，零 Token。
2. 失败时用视觉模型按语义重新定位，成功则记为 `healed`（自愈），并更新缓存。
3. 自愈后仍失败才判定为"步骤无法执行"。

报告里会单独统计自愈次数。自愈率持续偏高，说明页面缺少稳定的 `data-testid`，会作为一条 P3 建议提给研发。

---

## 4. 观察模型

```ts
interface Observation {
  url?: string;
  title?: string;
  screenshot?: string;            // 文件路径，供视觉模型使用
  a11yTree?: A11ySnapshot;        // 精简的无障碍树（可交互元素 + 文本）
  visibleText?: string;           // 截断后的可见文本
  pendingRequests: number;        // 尚未完成的请求数，用于判断"是否还在加载"
  deltas: {                       // 上一次 observe 之后新发生的事件
    console: ConsoleEntry[];
    network: NetworkEntry[];
    dialogs: string[];            // alert / confirm 等原生弹窗
    navigations: string[];
  };
  timing: { sinceLastActionMs: number; lastPaintMs?: number };
  api?: ApiObservation;           // 仅 api-critic
}
```

- **截图 + 无障碍树一起给**：无障碍树便宜、准确，用来选元素；截图用来判断视觉问题（遮挡、错位、对比度）。人格默认先用无障碍树，觉得"看起来有问题"时才请求截图分析，以控制 Token。
- `pendingRequests` 和 `timing` 是"急性子人格"判断"卡住了"的客观依据，不靠模型猜。

---

## 5. 环境扰动

```ts
interface Perturbation {
  network?: "fast" | "4g" | "slow_3g" | "offline_flap";  // offline_flap：间歇断网
  cpuSlowdown?: 1 | 2 | 4 | 6;
  device?: string;                // Playwright 设备名，如 "iPhone 14 Pro"
  locale?: string;                // 如 "en-US"，测国际化
  timezone?: string;
  colorScheme?: "light" | "dark";
}
```

人格可以绑定默认扰动，例如"急性子手机用户"默认 `slow_3g + cpuSlowdown 4`。扰动参数会写入 `Step` 和回归脚本，保证复现条件一致。

---

## 6. 三个 V1.0 驱动的具体说明

### 6.1 `web-playwright`

- 引擎：Chromium（默认），可在 `ai-qa.yaml` 中额外指定 Firefox 做兼容性抽查。
- 定位：Playwright 原生定位器 + Midscene 视觉兜底。
- 证据：Playwright Trace（包含每步的 DOM 快照、截图、网络、控制台）+ 视频 + HAR。

### 6.2 `h5-playwright`

- 引擎：**iPhone 设备用 WebKit，Android 设备用 Chromium**，尽量贴近真实内核。
- 开启触摸、设备视口、UA 和像素比模拟。
- 额外检查项：点击区域小于 44×44 像素、横向溢出滚动条、`position: fixed` 元素遮挡输入框、字号过小。

**需要明确告知用户的能力边界**：
- 这是浏览器模拟，**不是真实微信内置浏览器或 App 内 WebView**。依赖微信 JSSDK、App JSBridge 的功能（如微信支付、获取定位、调用相机）无法真实测试。
- 解决办法：在 `ai-qa.yaml` 里声明 `bridge_mocks`，由 Driver 在页面加载前注入一个假的 `wx` / `JSBridge` 对象，返回预设结果。这样能测到"调用之后页面怎么处理"，但测不到桥接本身。
- 真实键盘弹起、系统级手势不在 V1.0 范围，等 `mobile-app` 驱动接入真机后覆盖。

### 6.3 `api-critic`

没有界面，由"恶意/异常输入用户"和"权限越界试探者"两个人格驱动。

**输入**：`ai-qa.yaml` 中的 `openapi_spec`。没有 OpenAPI 文档时，从 Web 驱动录到的 HAR 中反推接口清单（准确度较低，报告中会标注）。

**探索策略**：

| 策略 | 做法 | 对应缺陷分类 |
| :--- | :--- | :--- |
| 边界值 | 超长字符串、负数、0、极大数、空数组、Unicode/Emoji | `input_validation_missing`、`server_error` |
| 缺字段/错类型 | 删除必填字段、字符串传数字、对象传数组 | `input_validation_missing` |
| 越权互换 | 用角色 A 的 Token 访问角色 B 的资源 ID | `unauthorized_access` |
| 未登录访问 | 去掉 Token 调用需要登录的接口 | `unauthorized_access` |
| 重复/并发提交 | 同一请求快速发送 2–5 次 | `duplicate_submission`、`data_inconsistent` |
| 响应泄露 | 检查响应中是否有密码哈希、手机号明文、内部堆栈 | `sensitive_data_exposed` |

**判定规则（不依赖模型主观判断）**：
- 任何 5xx → P0/P1 候选。
- 越权互换或未登录访问返回 2xx 且有数据 → P0 候选。
- 响应结构不符合 OpenAPI 声明 → P2 候选。
- 重复提交后 `data_probes` 显示数据重复 → P0 候选。

**安全限制**：只能访问沙箱网络内的服务；单接口请求频率上限默认 20 次/秒；`ai-qa.yaml` 中可用 `api_exclude` 排除不想测的接口（比如会触发真实外部调用但还没 Mock 的接口）。

---

## 7. 数据断言：`data_probes`（对 `ai-qa.yaml` 的补充）

界面显示"成功"不等于数据真的写对了。为了让各驱动都能验证落库结果，在 `ai-qa.yaml` 中新增：

```yaml
data_probes:
  orders_by_user:
    description: "查询当前测试用户的订单数量"
    command: "docker compose -f docker-compose.qa.yml exec -T db psql -U qa -tAc \"select count(*) from orders where user_email = '{{account.customer.username}}'\""
    returns: "number"
  approval_status:
    description: "查询最近一条报销单的审批状态"
    command: "docker compose -f docker-compose.qa.yml exec -T api npm run -s qa:probe approval-status"
    returns: "string"
```

- 由 Orchestrator 在宿主侧执行，**Tester-Bot 只能按名字调用，看不到命令内容和数据库结构**。
- 只允许只读命令，接入时由项目负责人确认。
- 人格不会主动想到查数据库，所以由去噪器在特定场景自动追加：提交类操作之后、重复点击之后、多角色接力之后。

---

## 8. 失败归因三分类

Driver 自己出错不能算成产品缺陷，否则误报会非常多。每个动作结果都必须带归因：

```ts
type Outcome =
  | { kind: "ok" }
  | { kind: "product_signal"; signal: ProductSignal }   // 可能是产品问题，交给人格和去噪器判断
  | { kind: "driver_error"; code: DriverErrorCode }     // 驱动自身问题，不进缺陷流程
  | { kind: "env_error"; code: EnvErrorCode };          // 环境问题，Orchestrator 处理

type DriverErrorCode = "locate_failed" | "action_not_supported" | "browser_crashed" | "model_timeout";
type EnvErrorCode = "sandbox_unhealthy" | "auth_expired" | "egress_blocked" | "probe_failed";
type ProductSignal =
  | "http_5xx" | "console_error" | "uncaught_exception" | "blank_page"
  | "no_feedback_timeout" | "unexpected_dialog" | "navigation_loop" | "assert_failed";
```

处理规则：
- `driver_error` 连续出现 3 次 → 当前人格会话重启；同一 run 内超过 10 次 → 熔断，原因记为 `driver_unstable`，提示可能是平台问题。
- `env_error/sandbox_unhealthy` → 暂停所有人格，重新执行健康检查，必要时重建沙箱，不消耗修复轮次。
- `egress_blocked` 只记录不报缺陷，但在报告中列出"被拦截的外部访问"，提醒项目补 Mock。

---

## 9. 证据采集

**以 Playwright Trace 为主干**：一个 trace 文件已经包含每一步的截图、DOM 快照、网络和控制台记录，报告站可以直接嵌入 Trace Viewer。在此基础上补充：

| 产物 | 生成方式 | 用途 |
| :--- | :--- | :--- |
| `trace/<persona>_<role>.zip` | 每个浏览器上下文全程开启 | 报告站逐步回放、开发者排查 |
| `video/<persona>_<role>.webm` | 每个上下文全程录制 | 时间轴回放、缺陷片段截取 |
| `har/<persona>.har` | 全程记录 | API 反推、网络证据 |
| `shots/*.png` | 每次 `act` 前后各一张 | Finding 证据、修复前后对比 |
| `api/<persona>.jsonl` | API 驱动逐条记录请求/响应 | API 缺陷证据 |

- 缺陷对应的视频片段按 `Step.timestamp_ms` 截取前 5 秒到后 5 秒，报告中点击直接跳转。
- 截图和日志落盘前过滤测试账号密码、Token 等敏感字段。

---

## 10. 回归脚本导出

缺陷被确认修复后，它的最短复现步骤会导出为回归脚本，之后每轮必跑，零 Token。

**Web/H5 → Playwright 测试文件**：

```ts
// 由 ai-qa 自动生成：BUG-03 fp_9c1e47，修复于 run_20261202_0931_a1b2 第 3 轮
test("fp_9c1e47 订单提交防重", async ({ page }) => {
  await page.goto("/m/checkout");
  const submit = page.getByRole("button", { name: "提交订单" });
  await submit.click();
  await submit.click();
  await expect(submit).toBeDisabled();
  await expectProbe("orders_by_user").toBe(1);
});
```

**API → 请求序列 JSON**，由平台内置的执行器运行，断言状态码、响应结构和 `data_probes` 结果。

**存放位置**：保存在平台侧（按仓库区分），不放进被测仓库，因为 Fixer-Agent 不能看到回归用例，否则可能"针对用例修"。报告站提供只读查看和下载。

---

## 11. 预留：`mobile-app` 驱动

接口完全复用第 1 节，差异只在能力声明和实现：

```ts
const mobileAppCapabilities: DriverCapabilities = {
  visual: true, multiRole: false, networkThrottle: false, cpuThrottle: false,
  deviceEmulation: false, touch: true, clockControl: false,
  actions: ["tap", "type", "swipe", "back", "wait", "assert", "probe"]
};
```

后续通过 Midscene Android（ADB）或 Appium 实现，设备可以是宿主机 USB 真机或安卓容器。iOS 和桌面端通过一个运行在对应机器上的轻量 Agent 主动连回 Orchestrator。V1.0 只保证接口和数据格式不需要改。

---

## 12. 资源与并发估算（单机）

| 项目 | 估算 |
| :--- | :--- |
| 每个浏览器上下文（含录屏和 trace） | 约 300–500 MB 内存 |
| 单个 run（3–5 个人格并行） | 约 2–3 GB 内存，2–4 核 CPU |
| 被测沙箱 | 取决于项目，通常 1–4 GB |
| 2–5 个 run 并发 | 建议宿主机 32 GB 内存、8 核以上，产物磁盘 200 GB 以上 |
| 单个 run 产物体积 | 约 200 MB–1 GB（主要是视频和 trace），默认保留 30 天 |

---

## 13. 待确认事项

1. **登录默认用预登录注入**，只派一个人格专门测登录流程。如果你们的登录本身经常出问题（比如 SSO 跳转复杂），可以改成每个人格都走一次真实登录，代价是每个 run 多花大约 10%–15% 的步数。
2. **回归脚本存放在平台侧**，研发在报告站只读查看。另一种做法是提交到被测仓库的 `.ai-qa/regression/`，研发可以直接在本地跑，但 Fixer 在修复时能看到这些用例，会削弱"盲修"的隔离。
3. **新增 `data_probes` 配置项**：需要项目方写几条只读查询命令。如果项目组不愿意暴露数据库，就只能依赖界面和接口判断，"数据写错但界面显示成功"这类问题会漏掉。
