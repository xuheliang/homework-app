export function createGenerationGate() {
  let generation = 0;
  return {
    next() {
      generation += 1;
      return generation;
    },
    current() {
      return generation;
    },
    isCurrent(token) {
      return token === generation;
    },
  };
}

export function createSubmissionLock() {
  const lockedForms = new WeakSet();
  return {
    acquire(form) {
      if (lockedForms.has(form)) return false;
      lockedForms.add(form);
      return true;
    },
    release(form) {
      lockedForms.delete(form);
    },
  };
}

export function createAsyncLock() {
  let locked = false;
  return {
    acquire() {
      if (locked) return false;
      locked = true;
      return true;
    },
    release() {
      locked = false;
    },
    isLocked() {
      return locked;
    },
  };
}
