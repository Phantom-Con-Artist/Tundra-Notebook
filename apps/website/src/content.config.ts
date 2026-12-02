import { defineCollection } from 'astro:content'
import { glob } from 'astro/loaders'
import { z } from 'astro/zod'

export const GROUPS = ['Start', 'The notebook', 'Your code', 'Agents', 'More'] as const

export const collections = {
  docs: defineCollection({
    loader: glob({ pattern: '**/*.mdx', base: './src/content/docs' }),
    schema: z.object({
      title: z.string(),
      description: z.string().min(70).max(165),
      group: z.enum(GROUPS),
      order: z.number()
    })
  })
}
