const mapping = require('./mapping.json')
module.exports = async (call) => {
  const url = '/api/v1/contacts/custom-fields/'
  const before = await call(url),
    added = []
  for (const [name, type] of Object.entries(mapping)) {
    const existing = before.find((d) => d.name === name)
    if (existing) {
      if (name === 'sales_stage' && Array.isArray(existing.options)) {
        const options = [...new Set([...existing.options, 'NEGOTIATING', 'APPROVAL_PENDING'])]
        if (options.length > existing.options.length) await call(url + existing.id + '/', 'PATCH', { options })
      }
      if (name === 'preferred_language' && !existing.options?.includes('Hinglish')) {
        if (!Array.isArray(existing.options)) throw Error('language options')
        await call(url + existing.id + '/', 'PATCH', { options: [...existing.options, 'Hinglish'] })
      }
      continue
    }
    const options =
      name === 'preferred_language'
        ? ['English', 'Hindi', 'Hinglish']
        : name === 'sales_stage'
          ? [
              'NEW_LEAD',
              'QUALIFIED',
              'QUOTATION_SENT',
              'NEGOTIATING',
              'APPROVAL_PENDING',
              'FOLLOW_UP_PENDING',
              'ORDER_CONFIRMED',
              'LOST',
            ]
          : name === 'customer_priority'
            ? ['High', 'Medium', 'Low']
            : undefined
    await call(url, 'POST', { name, type, ...(options ? { options } : {}) })
    added.push(name)
  }
  const after = await call(url)
  return {
    added,
    count: after.length,
    language: after.find((d) => d.name === 'preferred_language')?.options,
    mismatch: Object.entries(mapping)
      .filter(([name, type]) => !after.some((d) => d.name === name && d.type === type))
      .map(([name]) => name),
  }
}
