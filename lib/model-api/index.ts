import { getModelRuntimeWithExtensions } from "../model-runtime";
import { createModelApi } from "./handler";

export const modelApi = createModelApi(getModelRuntimeWithExtensions);
