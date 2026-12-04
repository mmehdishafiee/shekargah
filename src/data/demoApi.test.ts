import { beforeEach, describe, expect, it } from 'vitest'
import { tehranDateLabel } from '@/lib/engagement'
import { createDemoApi } from './demoApi'
import { DEMO_ADMIN_EMAIL, DEMO_USER_EMAIL, createDemoState } from './demoSeed'
import type { ShekargahApi } from './types'

let api: ShekargahApi

const input = {
  name: 'ابزار تازه',
  tagline: 'یک ابزار آزمایشی برای تست',
  description: 'توضیح کامل‌تر ابزار آزمایشی که از سی نویسه بیشتر است.',
  websiteUrl: 'https://example.com/new',
  categoryId: 'c-01',
  tags: [] as string[],
  logo: null,
  screenshots: [] as File[],
  credit: { role: 'maker' as const },
}

beforeEach(() => {
  api = createDemoApi({ storage: null, state: createDemoState() })
})

describe('demo backend mirrors the database rules', () => {
  it('lists only published products, sorted and filtered', async () => {
    const popular = await api.listProducts({ sort: 'popular', page: 0 })
    expect(popular.items.length).toBeGreaterThan(5)
    const counts = popular.items.map((p) => p.votesCount)
    expect(counts).toEqual([...counts].sort((a, b) => b - a))
    expect(popular.items.some((p) => p.name === 'کارنما')).toBe(false)

    const openSource = await api.listProducts({ sort: 'newest', category: 'open-source', page: 0 })
    expect(openSource.items.every((p) => p.category?.slug === 'open-source')).toBe(true)

    const search = await api.listProducts({ sort: 'popular', search: 'دفترچه', page: 0 })
    expect(search.items.map((p) => p.name)).toEqual(['دفترچه'])
  })

  it('requires sign-in to submit, and saves submissions as pending', async () => {
    await expect(api.submitProduct(input)).rejects.toMatchObject({ code: 'not_authenticated' })
    await api.signIn({ email: DEMO_USER_EMAIL, password: 'x' })
    const product = await api.submitProduct(input)
    expect(product.status).toBe('pending')
    expect(product.slug).toBe('ابزار-تازه')
    const feed = await api.listProducts({ sort: 'newest', page: 0 })
    expect(feed.items.some((p) => p.id === product.id)).toBe(false)
  })

  it('does not let regular users moderate', async () => {
    await api.signIn({ email: DEMO_USER_EMAIL, password: 'x' })
    const product = await api.submitProduct(input)
    await expect(api.moderateProduct(product.id, 'approve')).rejects.toMatchObject({ code: 'not_authorized' })
  })

  it('lets admins approve (and requires a note to reject)', async () => {
    await api.signIn({ email: DEMO_USER_EMAIL, password: 'x' })
    const product = await api.submitProduct(input)
    await api.signIn({ email: DEMO_ADMIN_EMAIL, password: 'x' })
    await expect(api.moderateProduct(product.id, 'reject')).rejects.toMatchObject({ code: 'note_required' })
    await api.moderateProduct(product.id, 'approve')
    const published = await api.getProduct(product.slug)
    expect(published).toMatchObject({ status: 'published', moderatorName: 'مدیر شکارگاه' })
  })

  it('allows one vote per user and keeps counts in sync', async () => {
    const [first] = (await api.listProducts({ sort: 'popular', page: 0 })).items
    await api.signIn({ email: DEMO_USER_EMAIL, password: 'x' })
    await api.vote(first!.id)
    await expect(api.vote(first!.id)).rejects.toMatchObject({ code: 'duplicate' })
    expect((await api.getProduct(first!.slug))!.votesCount).toBe(first!.votesCount + 1)
    await api.unvote(first!.id)
    expect((await api.getProduct(first!.slug))!.votesCount).toBe(first!.votesCount)
  })

  it('refuses votes and comments on unpublished products', async () => {
    await api.signIn({ email: DEMO_USER_EMAIL, password: 'x' })
    const product = await api.submitProduct(input)
    await expect(api.vote(product.id)).rejects.toMatchObject({ code: 'not_authorized' })
    await expect(api.addComment(product.id, 'سلام')).rejects.toMatchObject({ code: 'not_authorized' })
  })

  it('hides private submissions from other users', async () => {
    await api.signIn({ email: DEMO_USER_EMAIL, password: 'x' })
    const product = await api.submitProduct(input)
    await api.signOut()
    expect(await api.getProduct(product.slug)).toBeNull()
    const makerProducts = await api.listMakerProducts('u-sara')
    expect(makerProducts.every((p) => p.status === 'published')).toBe(true)
  })

  it('lets only authors or admins delete comments', async () => {
    const [first] = (await api.listProducts({ sort: 'popular', page: 0 })).items
    const [comment] = await api.listComments(first!.id)
    await api.signIn({ email: 'mina@demo.shekargah', password: 'x' })
    await expect(api.deleteComment(comment!.id)).rejects.toMatchObject({ code: 'not_authorized' })
    await api.signIn({ email: DEMO_ADMIN_EMAIL, password: 'x' })
    await api.deleteComment(comment!.id)
    expect((await api.listComments(first!.id)).some((c) => c.id === comment!.id)).toBe(false)
  })

  it('lists a member’s own comments and reviews with their product', async () => {
    const comments = await api.listProfileComments('u-sara')
    expect(comments.length).toBeGreaterThan(0)
    expect(comments.every((c) => c.product && c.product.slug.length > 0)).toBe(true)

    const reviews = await api.listProfileReviews('u-sara')
    expect(reviews.length).toBeGreaterThan(0)
    expect(reviews.every((r) => r.rating >= 1 && r.rating <= 5 && r.product)).toBe(true)

    // A member with no activity gets an empty timeline rather than everything.
    expect(await api.listProfileComments('u-nobody')).toEqual([])
    expect(await api.listProfileReviews('u-nobody')).toEqual([])
  })

  it('filters feed by tags and maps tags onto products', async () => {    const feed = await api.listProducts({ sort: 'newest', tags: ['open-source'], page: 0 })
    expect(feed.items.length).toBeGreaterThan(0)
    expect(feed.items.every((p) => p.tags.some((tag) => tag.slug === 'open-source'))).toBe(true)

    const empty = await api.listProducts({ sort: 'newest', tags: ['unknown'], page: 0 })
    expect(empty.items).toHaveLength(0)
  })

  it('enforces tag limits and validates tag slugs', async () => {
    await api.signIn({ email: DEMO_USER_EMAIL, password: 'x' })
    await expect(api.submitProduct({ ...input, tags: ['a', 'b', 'c', 'd', 'e', 'f'] })).rejects.toMatchObject({
      code: 'too_many_tags',
    })
    await expect(api.submitProduct({ ...input, tags: ['not-a-tag'] })).rejects.toMatchObject({ code: 'unknown_tag' })
  })

  it('stores tags on submitted products', async () => {
    await api.signIn({ email: DEMO_USER_EMAIL, password: 'x' })
    const product = await api.submitProduct({ ...input, tags: ['open-source', 'persian'] })
    const saved = await api.getProduct(product.slug)
    expect(saved?.tags.map((tag) => tag.slug).sort()).toEqual(['open-source', 'persian'])
  })

  it('lets makers tag their own pending products only', async () => {
    await api.signIn({ email: DEMO_USER_EMAIL, password: 'x' })
    const product = await api.submitProduct({ ...input, tags: [] })
    await api.setProductTags(product.id, ['ai'])
    expect((await api.getProduct(product.slug))?.tags.map((tag) => tag.slug)).toEqual(['ai'])
  })

  it('rejects tag edits on someone elses product or a published one', async () => {
    await api.signIn({ email: DEMO_USER_EMAIL, password: 'x' })
    const own = await api.submitProduct({ ...input, tags: [] })
    await api.signIn({ email: 'mina@demo.shekargah', password: 'x' })
    await expect(api.setProductTags(own.id, ['ai'])).rejects.toMatchObject({ code: 'not_authorized' })
    const published = (await api.listProducts({ sort: 'popular', page: 0 })).items[0]
    await api.signIn({ email: DEMO_ADMIN_EMAIL, password: 'x' })
    await api.setProductTags(published!.id, ['ai'])
    expect((await api.getProduct(published!.slug))?.tags.map((tag) => tag.slug)).toContain('ai')
  })

  it('saves and unsaves only published products, privately', async () => {
    await api.signIn({ email: DEMO_USER_EMAIL, password: 'x' })
    const [first] = (await api.listProducts({ sort: 'popular', page: 0 })).items
    await api.saveProduct(first!.id)
    await expect(api.saveProduct(first!.id)).rejects.toMatchObject({ code: 'duplicate' })
    expect(await api.listMySavedProductIds([first!.id])).toEqual([first!.id])
    const saved = await api.listMySavedProducts(0)
    expect(saved.items.some((p) => p.id === first!.id)).toBe(true)
    await api.signOut()
    expect(await api.listMySavedProductIds([first!.id])).toEqual([])
    await api.signIn({ email: DEMO_USER_EMAIL, password: 'x' })
    await api.unsaveProduct(first!.id)
    expect(await api.listMySavedProductIds([first!.id])).toEqual([])
  })

  it('rejects saving unpublished products', async () => {
    await api.signIn({ email: DEMO_USER_EMAIL, password: 'x' })
    const pending = await api.submitProduct({ ...input, tags: [] })
    await expect(api.saveProduct(pending.id)).rejects.toMatchObject({ code: 'not_authorized' })
  })

  it('counts a view once per viewer per day', async () => {
    const [first] = (await api.listProducts({ sort: 'popular', page: 0 })).items
    await api.recordProductView(first!.id, 'viewer-1')
    const afterOne = (await api.getProduct(first!.slug))!.viewsCount
    await api.recordProductView(first!.id, 'viewer-1')
    expect((await api.getProduct(first!.slug))!.viewsCount).toBe(afterOne)
    await api.recordProductView(first!.id, 'viewer-2')
    expect((await api.getProduct(first!.slug))!.viewsCount).toBe(afterOne + 1)
  })

  it('rejects views on pending products and blank viewer keys', async () => {
    await api.signIn({ email: DEMO_USER_EMAIL, password: 'x' })
    const pending = await api.submitProduct({ ...input, tags: [] })
    await expect(api.recordProductView(pending.id, 'v')).rejects.toMatchObject({ code: 'not_found' })
    const [first] = (await api.listProducts({ sort: 'popular', page: 0 })).items
    await expect(api.recordProductView(first!.id, '')).rejects.toMatchObject({ code: 'invalid_input' })
  })

  it('ranks leaderboard by window votes, not lifetime totals', async () => {
    await api.signIn({ email: DEMO_USER_EMAIL, password: 'x' })
    const [first] = (await api.listProducts({ sort: 'popular', page: 0 })).items
    await api.vote(first!.id)
    const board = await api.listLeaderboard({ period: 'daily', page: 0 })
    expect(board.items[0]?.id).toBe(first!.id)
    expect(board.items[0]?.score).toBe(1)
  })

  it('lists the products of a period even when nobody has voted yet', async () => {
    const newest = (await api.listProducts({ sort: 'newest', page: 0 })).items[0]!
    const weekly = await api.listLeaderboard({ period: 'weekly', page: 0 })
    const row = weekly.items.find((item) => item.id === newest.id)
    expect(row).toBeDefined()
    expect(row!.score).toBe(0)
    // A period with nothing published and nothing voted stays empty.
    const empty = await api.listLeaderboard({ period: 'monthly', page: 0, anchor: '2000-01-01' })
    expect(empty.items).toHaveLength(0)
  })

  it('ranks trending by recent votes and comments', async () => {
    await api.signIn({ email: DEMO_USER_EMAIL, password: 'x' })
    const [first, second] = (await api.listProducts({ sort: 'popular', page: 0 })).items
    await api.vote(second!.id)
    await api.addComment(first!.id, 'تست ترند')
    const trending = await api.listTrending(0)
    expect(trending.items.length).toBeGreaterThan(0)
    expect(trending.items[0]?.score).toBeGreaterThanOrEqual(1)
  })

  it('returns only products published on the requested day', async () => {
    const published = (await api.listProducts({ sort: 'newest', page: 0 })).items[0]!
    const target = tehranDateLabel(new Date(published.publishedAt!))
    const daily = await api.listDailyProducts({ date: target, page: 0 })
    expect(daily.items.length).toBeGreaterThan(0)
    expect(daily.items.every((p) => p.publishedAt && tehranDateLabel(new Date(p.publishedAt)) === target)).toBe(true)
    const other = await api.listDailyProducts({ date: '2000-01-01', page: 0 })
    expect(other.items).toHaveLength(0)
  })

  it('shows a whole week of winners, stepping back to the last non-empty week', async () => {
    const groups = await api.listDailyWinners({ days: 7, perDay: 5 })
    expect(groups.length).toBeGreaterThan(0)
    // Newest day first, and no day repeats.
    const days = groups.map((group) => group.day)
    expect(days).toEqual([...days].sort((a, b) => b.localeCompare(a)))
    expect(new Set(days).size).toBe(days.length)
    // Every group is inside the seven-day window that ends on the newest day.
    const newest = days[0]!
    const start = new Date(`${newest}T00:00:00+03:30`).getTime() - 6 * 24 * 60 * 60 * 1000
    for (const group of groups) {
      const at = new Date(`${group.day}T00:00:00+03:30`).getTime()
      expect(at).toBeGreaterThanOrEqual(start)
      expect(group.items.length).toBeLessThanOrEqual(5)
      expect(group.items.map((item) => item.rank)).toEqual(group.items.map((_, i) => i + 1))
    }
  })

  it('falls back to an earlier week when the current one is empty', async () => {
    // Seed the demo state as if "now" were a month ago, so every product is at
    // least four weeks old and the week ending today is empty. The home list
    // must then step back to the most recent week that launched products.
    const aMonthAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000)
    const oldApi = createDemoApi({ storage: null, state: createDemoState(aMonthAgo) })
    const groups = await oldApi.listDailyWinners({ days: 7, perDay: 5 })
    expect(groups.length).toBeGreaterThan(0)
    const newest = groups[0]!
    const weekAgo = Date.now() - 7 * 24 * 60 * 60 * 1000
    expect(new Date(`${newest.day}T00:00:00+03:30`).getTime()).toBeLessThan(weekAgo)
  })
})
