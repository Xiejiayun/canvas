import { ProductApiError } from "./product-adapter";

const GENERATION_FAILURE_CN: Record<string, string> = {
  generation_provider_failed: "所选模型未能生成有效的初稿，请重试或调整描述后再试。",
  generation_timeout: "生成请求已超时，请重试或在模型设置中调大超时时间。",
  generation_provider_timeout: "模型响应超时，尚未完成本次请求，请重试或调大超时时间。",
  generation_cancelled: "本次生成请求已取消。",
  generation_configuration_invalid: "生成配置无效，请检查所选模型与超时设置。",
  generation_model_mismatch: "请使用连接设置中当前选定的模型。",
  generation_provider_not_connected: "模型服务尚未连接，请重新连接后再试。",
  generation_provider_authentication_failed: "模型服务身份验证失败，请重新连接后再试。",
  generation_provider_startup_failed: "模型服务未能启动，请稍后重试。",
  generation_session_failed: "模型会话异常中断，请重试。",
  generation_plan_invalid: "模型未生成有效的执行计划，请重试。",
  generation_task_incomplete: "模型未完成当前步骤，请重试。",
  generation_web_search_incomplete: "模型的联网检索未能完成，请检查网络或检索权限后重试。",
  generation_scene_plan_invalid: "3D 结构方案中的部件、尺寸或依据不一致，请补充说明后重试。",
  generation_scene_evidence_required: "无法核实所需的型号、尺寸或装配关系，请补充规格说明或允许生成示意模型。",
  generation_scene_geometry_failed: "实测几何尺寸与 3D 方案仍存在偏差，请在继续前检查尺寸、数量或连接关系。",
  generation_artifact_invalid: "模型未返回可编辑的有效作品，请重试。",
  generation_visual_review_unavailable: "视觉检查服务暂不可用，请稍后重试。",
  generation_visual_review_failed: "作品在自动修复后仍存在视觉或交互问题，请调整描述或重试生成。",
  generation_native_render_unavailable: "原生渲染检查暂不可用，待渲染服务就绪后可基于已保存初稿继续。",
  generation_native_resource_unavailable: "原生 3D/海报资源暂存凭证已失效或存储暂不可用，请重试或重新发起创建。",
  generation_native_render_failed: "原生初稿在自动修复后仍未通过渲染检查，可在画布中恢复或打开已保存初稿。",
  generation_native_quality_unverified: "基础渲染检查不验证需求准确度、视觉品质或真实尺寸，使用前请人工复核。",
  generation_native_manual_takeover: "已转为手动编辑，尚未完成的检查项仍需在使用前复核。",
  generation_native_quality_unavailable: "原生画面复核未能完成，请使用支持图像理解的模型继续恢复已保存初稿。",
  generation_native_quality_failed: "原生初稿在自动修复后仍存在视觉或需求偏差，可在画布中继续恢复已保存初稿。",
  generation_native_human_review_required: "AI 画面复核已通过，使用前请确认事实准确性与尺寸规格。",
  generation_artifact_missing: "模型未生成可编辑的作品，请重试。",
  generation_delegation_incomplete: "子任务仍在运行中，暂无法完成作品定稿。",
  generation_user_input_required: "本次生成需要你的补充回答，请在支持交互的客户端中继续。",
  generation_user_input_cancelled: "已取消回答生成提问。",
  generation_cleanup_failed: "模型会话清理失败，请重试。",
  generation_response_invalid: "模型返回了不符合预期的响应，请重试。",
  generation_upstream_rejected: "模型服务拒绝了本次请求，请检查模型访问权限或配额后重试。",
  generation_already_running: "该生成任务仍在运行中，打开画布即可查看实时进度。",
  generation_identity_conflict: "生成请求标识已被其他请求占用，请重新发起创建。",
  generation_lease_lost: "该生成任务已由其他实例接管，请重新打开画布查看最新进度。",
  generation_interrupted: "生成任务已中断，已保存的进度可在画布中继续恢复。",
  canvas_deleted: "原画布已被删除，请新建画布后重新生成。",
  workspace_not_found: "找不到对应的画布工作区，可能已被删除。",
  project_not_found: "找不到对应的项目空间。",
  project_write_forbidden: "当前账号没有此项目的编辑权限。",
  native_generation_unavailable: "当前运行环境暂不支持原生作品存储。",
  generation_draft_unavailable: "未找到可用的已保存初稿，请重新加载画布或恢复生成。",
  generation_context_changed: "项目记忆在生成开始前已更新，请重试。",
  generation_context_missing: "找不到原请求绑定的项目记忆版本，请重试。",
  generation_reference_changed: "引用的画布作品已发生变化，请重新选择引用后再试。",
  generation_reference_missing: "无法读取引用的画布作品，请检查后重试。",
};

const KNOWN_ENGLISH_MESSAGES_CN: Record<string, string> = {
  "Failed to fetch": "暂时无法连接服务，请检查网络后重试。",
  "NetworkError when attempting to fetch resource.": "暂时无法连接服务，请检查网络后重试。",
  "The configured generation provider could not produce a valid draft.": GENERATION_FAILURE_CN.generation_provider_failed!,
  "The generation request timed out. Try again or increase the generation timeout.": GENERATION_FAILURE_CN.generation_timeout!,
  "The generation provider timed out before completing the request. Try again or increase the timeout.": GENERATION_FAILURE_CN.generation_provider_timeout!,
  "The generation request was cancelled.": GENERATION_FAILURE_CN.generation_cancelled!,
  "Generation was cancelled before its draft was saved.": GENERATION_FAILURE_CN.generation_cancelled!,
  "Generation settings are invalid. Check the selected model and timeout.": GENERATION_FAILURE_CN.generation_configuration_invalid!,
  "Use the model selected in the connection settings.": GENERATION_FAILURE_CN.generation_model_mismatch!,
  "The generation provider is not connected. Reconnect and try again.": GENERATION_FAILURE_CN.generation_provider_not_connected!,
  "The generation provider could not authenticate. Reconnect and try again.": GENERATION_FAILURE_CN.generation_provider_authentication_failed!,
  "The generation provider could not start. Try again.": GENERATION_FAILURE_CN.generation_provider_startup_failed!,
  "The generation provider session failed. Try again.": GENERATION_FAILURE_CN.generation_session_failed!,
  "The generation provider did not create a valid TODO plan.": GENERATION_FAILURE_CN.generation_plan_invalid!,
  "The generation provider did not complete the active TODO.": GENERATION_FAILURE_CN.generation_task_incomplete!,
  "The generation provider's web search did not complete. Check search access and try again.": GENERATION_FAILURE_CN.generation_web_search_incomplete!,
  "The 3D plan did not contain consistent parts, dimensions and evidence. Check the specification and try again.": GENERATION_FAILURE_CN.generation_scene_plan_invalid!,
  "The requested model, dimensions or fit could not be verified. Supply the missing specifications or explicitly allow an illustrative model.": GENERATION_FAILURE_CN.generation_scene_evidence_required!,
  "Measured geometry still differs from the 3D plan. Review the reported dimensions, counts or connections before continuing.": GENERATION_FAILURE_CN.generation_scene_geometry_failed!,
  "The generation provider did not return a valid editable artifact.": GENERATION_FAILURE_CN.generation_artifact_invalid!,
  "The App could not be visually inspected. The isolated browser runner is unavailable or returned invalid evidence. Try again when it is ready.": GENERATION_FAILURE_CN.generation_visual_review_unavailable!,
  "The App has unresolved visual or interaction defects after review. Refine the request or retry generation.": GENERATION_FAILURE_CN.generation_visual_review_failed!,
  "The native rendering check is unavailable. Resume to retry with any saved draft when the renderer is ready.": GENERATION_FAILURE_CN.generation_native_render_unavailable!,
  "The native resource could not be stored or read with its authorized binding. Retry when resource storage is available; expired uploads require creating the resource again.": GENERATION_FAILURE_CN.generation_native_resource_unavailable!,
  "The native draft did not pass rendering checks after repair. Resume to retry with any saved draft.": GENERATION_FAILURE_CN.generation_native_render_failed!,
  "Basic rendering checks do not verify brief accuracy, visual quality or physical dimensions. Review the draft before using it.": GENERATION_FAILURE_CN.generation_native_quality_unverified!,
  "Manual editing was requested. Unfinished checks have not been completed; review the draft before relying on it.": GENERATION_FAILURE_CN.generation_native_manual_takeover!,
  "The native image review could not finish. Resume to retry with the saved draft and a model that supports images.": GENERATION_FAILURE_CN.generation_native_quality_unavailable!,
  "The native draft still has visual or brief-matching defects after repair. Resume to retry with the saved draft.": GENERATION_FAILURE_CN.generation_native_quality_failed!,
  "AI image review passed. Review the draft before using it; factual accuracy and physical dimensions are not certified.": GENERATION_FAILURE_CN.generation_native_human_review_required!,
  "The generation provider did not produce an editable artifact.": GENERATION_FAILURE_CN.generation_artifact_missing!,
  "Delegated work is still running; the Canvas artifact cannot be finalized.": GENERATION_FAILURE_CN.generation_delegation_incomplete!,
  "This generation needs a user answer. Use a Canvas client that supports interactive generation.": GENERATION_FAILURE_CN.generation_user_input_required!,
  "The user cancelled the generation question.": GENERATION_FAILURE_CN.generation_user_input_cancelled!,
  "The generation provider session cleanup failed.": GENERATION_FAILURE_CN.generation_cleanup_failed!,
  "The generation provider did not return the expected response.": GENERATION_FAILURE_CN.generation_response_invalid!,
  "The generation provider rejected the request. Check provider access and try again.": GENERATION_FAILURE_CN.generation_upstream_rejected!,
  "This task is still running. Its saved progress will remain available.": GENERATION_FAILURE_CN.generation_already_running!,
  "This task is still running. Wait until it stops before opening its saved draft.": "该生成任务仍在运行中，请等待其停止后再打开已保存初稿。",
  "Generation key was reused with a different request or owner.": GENERATION_FAILURE_CN.generation_identity_conflict!,
  "The task was taken over by another server. Reload its saved progress.": GENERATION_FAILURE_CN.generation_lease_lost!,
  "This task was interrupted. Its saved progress is available to resume.": GENERATION_FAILURE_CN.generation_interrupted!,
  "This canvas was deleted. Create a new canvas to generate again.": GENERATION_FAILURE_CN.canvas_deleted!,
  "Project workspace was not found.": GENERATION_FAILURE_CN.workspace_not_found!,
  "Project was not found.": GENERATION_FAILURE_CN.project_not_found!,
  "Canvases could not be loaded. Try again.": "无法加载画布列表，请重试。",
  "Canvases could not be loaded.": "无法加载画布列表，请重试。",
  "Canvas could not be opened.": "无法打开画布，请稍后重试。",
  "Open the current canvas and finish saving it before starting another canvas.": "请先打开当前画布并完成保存，再创建新画布。",
  "Open the current canvas and finish saving it before switching canvases.": "请先打开当前画布并完成保存，再切换画布。",
};

/**
 * Localizes known server error messages and codes for `zh-CN` surfaces while
 * preserving custom/unknown messages verbatim (e.g., controlled test fixtures).
 */
export function localizeSubmissionErrorMessage(message: string): string {
  const trimmed = message.trim();
  const exact = KNOWN_ENGLISH_MESSAGES_CN[trimmed];
  if (exact !== undefined) return exact;
  const prefix = "结果已保存，但暂时未能打开画布。";
  if (trimmed.startsWith(prefix)) {
    const rest = trimmed.slice(prefix.length).trim();
    const localizedRest = KNOWN_ENGLISH_MESSAGES_CN[rest];
    if (localizedRest !== undefined) return `${prefix}${localizedRest}`;
  }
  return message;
}

export function localizeSubmissionError(error: unknown, fallback: string): string {
  if (error instanceof ProductApiError) {
    const byMessage = KNOWN_ENGLISH_MESSAGES_CN[error.message.trim()];
    if (byMessage !== undefined) return byMessage;
    // Only use code mapping when the server returned its standard message for that code
    // or a generic HTTP fallback, so custom messages on reused codes (e.g. tests) remain intact.
    if (/^Product API request failed \(\d+\)\.$/u.test(error.message.trim())) {
      const byCode = GENERATION_FAILURE_CN[error.code];
      if (byCode !== undefined) return byCode;
    }
    const byCode = GENERATION_FAILURE_CN[error.code];
    if (byCode !== undefined && error.message.trim() === "") return byCode;
    return localizeSubmissionErrorMessage(error.message);
  }
  if (error instanceof Error) {
    return localizeSubmissionErrorMessage(error.message);
  }
  return fallback;
}

export function isCanvasDeletedError(error: unknown): boolean {
  if (error instanceof ProductApiError) {
    return error.code === "canvas_deleted"
      || error.code === "workspace_not_found"
      || error.status === 404 && error.code !== "fixture_endpoint_unused";
  }
  return false;
}
