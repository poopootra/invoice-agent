/** Google Cloud の Vertex AI。ログインには Google Cloud のADCだけを使い、APIキーは使わない。 */

import { readFileSync } from "node:fs"

import { ApiError, createPartFromBase64, GoogleGenAI } from "@google/genai"

import { inferenceError, isObject, parseJson, type Request, TASK } from "./job.ts"

/** AI_MODEL が空のときのモデル。以前使っていた Antigravity SDK の既定と同じ。 */
const DEFAULT_MODEL = "gemini-4-hydrogen"

export async function readWithVertex(request: Request): Promise<unknown> {
  const { project, location, images, schema, skill, model } = request
  const client = new GoogleGenAI({
    enterprise: true,
    project,
    location,
    // 認証の処理でも指定されたプロジェクトを使い、gcloud の実行や Google への照会をさせない。
    googleAuthOptions: { projectId: project },
  })
  try {
    const response = await client.models.generateContent({
      model: model || DEFAULT_MODEL,
      contents: [
        TASK,
        ...images.map((image) =>
          createPartFromBase64(readFileSync(image).toString("base64"), "image/png")
        ),
      ],
      config: {
        systemInstruction: skill,
        responseMimeType: "application/json",
        responseJsonSchema: withoutNullEnum(schema),
      },
    })
    return parseJson(response.text)
  } catch (error) {
    throw inferenceError(String(error), error instanceof ApiError ? error.status : undefined)
  }
}

/** Vertex AI の enum は null を受け付けないため、同じ意味の anyOf に書き換える。 */
function withoutNullEnum(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(withoutNullEnum)
  if (!isObject(schema)) return schema
  const { enum: values, type, ...rest } = schema
  if (!Array.isArray(values) || !values.includes(null)) {
    return Object.fromEntries(
      Object.entries(schema).map(([key, value]) => [key, withoutNullEnum(value)])
    )
  }
  const types = [type].flat().filter((name) => name !== undefined && name !== "null")
  const allowed = {
    ...(types.length && { type: types.length === 1 ? types[0] : types }),
    enum: values.filter((value) => value !== null),
  }
  return { ...rest, anyOf: [allowed, { type: "null" }] }
}
