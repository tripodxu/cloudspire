import { validateBoundedIntEnvVar } from '../envValidation.js'
import { getTaskOutputPath } from './diskOutput.js'

export const TASK_MAX_OUTPUT_UPPER_LIMIT = 160_000
export const TASK_MAX_OUTPUT_DEFAULT = 32_000

export function getMaxTaskOutputLength(): number {
  const result = validateBoundedIntEnvVar(
    'TASK_MAX_OUTPUT_LENGTH',
    process.env.TASK_MAX_OUTPUT_LENGTH,
    TASK_MAX_OUTPUT_DEFAULT,
    TASK_MAX_OUTPUT_UPPER_LIMIT,
  )
  return result.effective
}

/**
 * Format task output for API consumption, truncating if too large.
 * Include a path only when the file represents this output. A local agent
 * reply has no standalone output file.
 */
export function formatTaskOutput(
  output: string,
  taskId: string | undefined,
): { content: string; wasTruncated: boolean } {
  const maxLen = getMaxTaskOutputLength()

  if (output.length <= maxLen) {
    return { content: output, wasTruncated: false }
  }

  const header = taskId === undefined ? '[Truncated agent reply]\n\n'
    : `[Truncated. Full output: ${getTaskOutputPath(taskId)}]\n\n`
  const availableSpace = maxLen - header.length
  if (availableSpace <= 0) return { content: header.slice(0, maxLen), wasTruncated: true }
  const truncated = output.slice(-availableSpace)

  return { content: header + truncated, wasTruncated: true }
}
