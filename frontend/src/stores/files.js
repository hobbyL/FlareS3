import { defineStore } from 'pinia'
import api from '../services/api.js'

export const useFilesStore = defineStore('files', {
  state: () => ({
    files: [],
    total: 0,
    page: 1,
    limit: 20,
    loading: false,
    requestId: 0,
    filters: {},
    mode: 'active',
  }),

  actions: {
    async fetchFiles(page = 1, limit = this.limit, filters = this.filters, options = {}) {
      const requestId = ++this.requestId
      const query = { ...filters }
      const mode = options?.mode === 'trash' ? 'trash' : 'active'
      const shouldAppend =
        Boolean(options?.append) &&
        mode === this.mode &&
        page === this.page + 1 &&
        limit === this.limit &&
        Object.keys(query).length === Object.keys(this.filters).length &&
        Object.keys(query).every((key) => query[key] === this.filters[key])
      if (options?.append && !shouldAppend) page = 1
      this.loading = true
      try {
        const response =
          mode === 'trash'
            ? await api.getTrashFiles(page, limit, query)
            : await api.getFiles(page, limit, query)
        if (requestId !== this.requestId) return false
        const nextFiles = response.files || []

        this.files = shouldAppend ? [...this.files, ...nextFiles] : nextFiles
        this.total = response.total
        this.page = response.page
        this.limit = response.limit
        this.filters = query
        this.mode = mode
        return true
      } catch (error) {
        if (requestId !== this.requestId) return false
        throw error
      } finally {
        if (requestId === this.requestId) this.loading = false
      }
    },

    async deleteFile(fileId) {
      await api.deleteFile(fileId)
      await this.fetchFiles(this.page, this.limit, this.filters, { mode: this.mode })
    },

    async restoreFile(fileId) {
      await api.restoreFile(fileId)
      await this.fetchFiles(this.page, this.limit, this.filters, { mode: this.mode })
    },

    async permanentlyDeleteFile(fileId) {
      await api.permanentlyDeleteFile(fileId)
      await this.fetchFiles(this.page, this.limit, this.filters, { mode: this.mode })
    },
  },
})
